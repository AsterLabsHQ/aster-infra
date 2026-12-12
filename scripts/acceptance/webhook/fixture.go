// The fixture runs only in the disposable Webhook acceptance environment.
package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	apiURL      = "http://api:8080"
	controlURL  = "http://receiver:8081"
	callbackURL = "https://receiver.webhook.test/events"
	tokenEnv    = "ONES_WEBHOOK_FIXTURE_API_TOKEN"
	bodyLimit   = 64 << 10
	retryAfter  = 38 * time.Second
	titlePrefix = "Fixture private title: "
	stepsPrefix = "Fixture private field: "
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(args []string) error {
	switch {
	case len(args) == 2 && args[0] == "tls":
		return generateCertificates(args[1])
	case len(args) == 2 && args[0] == "receiver":
		return serveReceiver(args[1], os.Getenv(tokenEnv))
	case len(args) == 1 && args[0] == "exercise":
		if os.Getenv("ONES_WEBHOOK_FIXTURE_API_URL") != apiURL ||
			os.Getenv("ONES_WEBHOOK_FIXTURE_RECEIVER_URL") != callbackURL ||
			os.Getenv("ONES_WEBHOOK_FIXTURE_RECEIVER_CONTROL_URL") != controlURL {
			return errors.New("fixture exercise requires the isolated Compose hostnames")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 160*time.Second)
		defer cancel()
		return exercise(ctx, os.Getenv(tokenEnv))
	default:
		return errors.New("expected tls <directory>, receiver <directory>, or exercise")
	}
}

func generateCertificates(dir string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	caKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	serverKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	now := time.Now()
	ca := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Ones isolated Webhook fixture CA"},
		NotBefore: now.Add(-time.Hour), NotAfter: now.Add(12 * time.Hour),
		BasicConstraintsValid: true, IsCA: true, KeyUsage: x509.KeyUsageCertSign,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		return err
	}
	server := &x509.Certificate{
		SerialNumber: big.NewInt(2), DNSNames: []string{"receiver.webhook.test"},
		NotBefore: ca.NotBefore, NotAfter: ca.NotAfter,
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	serverDER, err := x509.CreateCertificate(rand.Reader, server, ca, &serverKey.PublicKey, caKey)
	if err != nil {
		return err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(serverKey)
	if err != nil {
		return err
	}
	for _, file := range []struct {
		name, kind string
		der        []byte
		perm       os.FileMode
	}{
		{"ca.pem", "CERTIFICATE", caDER, 0644},
		{"server.pem", "CERTIFICATE", serverDER, 0644},
		{"server.key", "PRIVATE KEY", keyDER, 0600},
	} {
		if err := os.WriteFile(filepath.Join(dir, file.name), pem.EncodeToMemory(&pem.Block{Type: file.kind, Bytes: file.der}), file.perm); err != nil {
			return err
		}
	}
	return nil
}

type event struct {
	ID            string                     `json:"event_id"`
	Type          string                     `json:"type"`
	SchemaVersion int                        `json:"schema_version"`
	ProjectID     string                     `json:"project_id"`
	Actor         map[string]json.RawMessage `json:"actor"`
	Resource      struct {
		ID       string          `json:"id"`
		Type     string          `json:"type"`
		Revision json.RawMessage `json:"revision"`
	} `json:"resource"`
	Data map[string]json.RawMessage `json:"data"`
}

type receipt struct {
	ID        string
	EventID   string
	ProjectID string
	RecordID  string
	Digest    string
	Status    int
	ArrivedAt time.Time
}

type receiverStatus struct {
	Verifications int
	Rejected      int
	Deliveries    []receipt
}

type receiver struct {
	mu     sync.Mutex
	key    []byte
	status receiverStatus
}

func serveReceiver(dir, token string) error {
	if len(token) < 32 {
		return errors.New("fixture receiver requires the isolated control credential")
	}
	pair, err := tls.LoadX509KeyPair(filepath.Join(dir, "server.pem"), filepath.Join(dir, "server.key"))
	if err != nil {
		return errors.New("could not load the fixture TLS identity")
	}
	r := &receiver{}
	tlsRoutes := http.NewServeMux()
	tlsRoutes.HandleFunc("POST /events", r.accept)
	secure := &http.Server{Addr: ":443", Handler: tlsRoutes, ReadHeaderTimeout: 3 * time.Second,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{pair}}}
	controlRoutes := http.NewServeMux()
	controlRoutes.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	controlRoutes.HandleFunc("PUT /configure", requireControlToken(token, r.configure))
	controlRoutes.HandleFunc("GET /status", requireControlToken(token, r.inspect))
	control := &http.Server{Addr: ":8081", Handler: controlRoutes, ReadHeaderTimeout: 3 * time.Second}
	secureListener, err := net.Listen("tcp", secure.Addr)
	if err != nil {
		return fmt.Errorf("could not bind the fixture HTTPS listener: %w", err)
	}
	defer secureListener.Close()
	controlListener, err := net.Listen("tcp", control.Addr)
	if err != nil {
		return fmt.Errorf("could not bind the fixture control listener: %w", err)
	}
	defer controlListener.Close()
	failure := make(chan error, 2)
	go func() { failure <- secure.ServeTLS(secureListener, "", "") }()
	go func() { failure <- control.Serve(controlListener) }()
	return fmt.Errorf("fixture receiver stopped: %w", <-failure)
}

func requireControlToken(token string, handle http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		if !hmac.Equal([]byte(req.Header.Get("Authorization")), []byte("Bearer "+token)) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		handle(w, req)
	}
}

func (r *receiver) configure(w http.ResponseWriter, req *http.Request) {
	var config struct{ Secret string }
	if err := json.NewDecoder(http.MaxBytesReader(w, req.Body, 1024)).Decode(&config); err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	value, ok := strings.CutPrefix(config.Secret, "whsec_")
	key, err := base64.StdEncoding.Strict().DecodeString(value)
	if !ok || err != nil || len(key) != sha256.Size {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.key) != 0 {
		w.WriteHeader(http.StatusConflict)
		return
	}
	r.key = key
	w.WriteHeader(http.StatusNoContent)
}

func (r *receiver) inspect(w http.ResponseWriter, _ *http.Request) {
	r.mu.Lock()
	defer r.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(r.status)
}

func (r *receiver) accept(w http.ResponseWriter, req *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, req.Body, bodyLimit))
	r.mu.Lock()
	defer r.mu.Unlock()
	if err != nil || req.TLS == nil || req.TLS.ServerName != "receiver.webhook.test" || !signedRequest(req.Header, r.key, body) {
		r.status.Rejected++
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var kind struct {
		Type      string `json:"type"`
		Challenge string `json:"challenge"`
	}
	if json.Unmarshal(body, &kind) == nil && kind.Type == "subscription.verification" && kind.Challenge != "" {
		r.status.Verifications++
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"challenge": kind.Challenge})
		return
	}
	var msg event
	if json.Unmarshal(body, &msg) != nil || !publicCreatedEvent(msg, body) {
		r.status.Rejected++
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	status := http.StatusTooManyRequests
	for _, prev := range r.status.Deliveries {
		if prev.EventID == msg.ID {
			status = http.StatusNoContent
			break
		}
	}
	digest := sha256.Sum256(body)
	r.status.Deliveries = append(r.status.Deliveries, receipt{
		ID: req.Header.Get("Webhook-Id"), EventID: msg.ID, RecordID: msg.Resource.ID, ProjectID: msg.ProjectID,
		Digest: hex.EncodeToString(digest[:]), Status: status, ArrivedAt: time.Now().UTC(),
	})
	if status == http.StatusTooManyRequests {
		w.Header().Set("Retry-After", strconv.FormatInt(int64(retryAfter/time.Second), 10))
	}
	w.WriteHeader(status)
}

func signedRequest(header http.Header, key, raw []byte) bool {
	for _, name := range []string{"Webhook-Id", "Webhook-Timestamp", "Webhook-Signature"} {
		if len(header.Values(name)) != 1 || header.Get(name) == "" {
			return false
		}
	}
	if len(key) != sha256.Size || header.Get("Content-Type") != "application/json" {
		return false
	}
	stamp := header.Get("Webhook-Timestamp")
	seconds, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil || time.Since(time.Unix(seconds, 0)).Abs() > 5*time.Minute {
		return false
	}
	mac := hmac.New(sha256.New, key)
	_, _ = io.WriteString(mac, header.Get("Webhook-Id")+"."+stamp+".")
	_, _ = mac.Write(raw)
	for _, entry := range strings.Fields(header.Get("Webhook-Signature")) {
		encoded, ok := strings.CutPrefix(entry, "v1,")
		if !ok {
			continue
		}
		signature, err := base64.StdEncoding.Strict().DecodeString(encoded)
		if err == nil && hmac.Equal(signature, mac.Sum(nil)) {
			return true
		}
	}
	return false
}

func publicCreatedEvent(msg event, raw []byte) bool {
	if msg.Type != "work_item.created" || msg.SchemaVersion != 1 || msg.ID == "" || msg.ProjectID == "" ||
		msg.Resource.Type != "work_item" || msg.Resource.ID == "" || len(msg.Resource.Revision) != 0 ||
		len(msg.Actor) != 1 || string(msg.Actor["kind"]) != `"member"` || string(msg.Data["typeId"]) != `"bug"` {
		return false
	}
	for _, marker := range []string{titlePrefix, stepsPrefix, `"title"`, `"values"`, `"bug_steps"`} {
		if bytes.Contains(raw, []byte(marker)) {
			return false
		}
	}
	return true
}

type identifier struct {
	ID string `json:"id"`
}

type subscription struct {
	identifier
	Status      string `json:"status"`
	StartCursor string `json:"startCursor"`
}

type delivery struct {
	identifier
	EventID        string     `json:"eventId"`
	EventType      string     `json:"eventType"`
	Status         string     `json:"status"`
	AttemptCount   int        `json:"attemptCount"`
	LastStatusCode int        `json:"lastStatusCode"`
	LastAttemptAt  *time.Time `json:"lastAttemptAt"`
	NextAttemptAt  *time.Time `json:"nextAttemptAt"`
	FailureReason  string     `json:"failureReason"`
}

type feed[T any] struct {
	Items []T `json:"items"`
}

type fixtureClient struct {
	http *http.Client
}

func exercise(ctx context.Context, ownerToken string) error {
	if len(ownerToken) < 32 {
		return errors.New("fixture exercise requires the isolated control credential")
	}
	client := fixtureClient{http: &http.Client{
		Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 7 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	if err := waitFor(ctx, "isolated services ready", func() (bool, error) {
		api := client.get(ctx, apiURL+"/healthz", "", "API readiness", http.StatusOK, nil)
		rcvr := client.get(ctx, controlURL+"/healthz", "", "receiver readiness", http.StatusNoContent, nil)
		return api == nil && rcvr == nil, nil
	}); err != nil {
		return err
	}
	admin := "Bearer " + ownerToken
	app, err := installFixtureApplication(ctx, client, admin)
	if err != nil {
		return err
	}
	return exerciseDelivery(ctx, client, admin, app)
}

type fixtureApplication struct {
	authorization string
	projectID     string
	grantPath     string
	installation  string
}

func installFixtureApplication(ctx context.Context, client fixtureClient, admin string) (fixtureApplication, error) {
	var out fixtureApplication
	var space identifier
	if err := client.json(ctx, http.MethodPost, apiURL+"/open/v1/spaces", admin, "create space", http.StatusCreated,
		map[string]string{"name": "Webhook acceptance space"}, &space); err != nil {
		return out, err
	}
	projectInput := map[string]string{"name": "Webhook acceptance project", "templateId": "software", "spaceId": space.ID}
	var preview struct {
		Hash string `json:"previewHash"`
	}
	if err := client.json(ctx, http.MethodPost, apiURL+"/open/v1/projects:preview", admin, "preview project", http.StatusOK,
		projectInput, &preview); err != nil {
		return out, err
	}
	projectInput["previewHash"] = preview.Hash
	var project identifier
	if err := client.json(ctx, http.MethodPost, apiURL+"/open/v1/projects", admin, "create project", http.StatusCreated,
		projectInput, &project); err != nil {
		return out, err
	}
	var application identifier
	scopes := []string{"events:read", "events:manage", "work_items:read"}
	if err := client.json(ctx, http.MethodPost, apiURL+"/open/v1/applications", admin, "create application", http.StatusCreated,
		map[string]any{"name": "Webhook acceptance application", "visibility": "private", "scopes": scopes}, &application); err != nil {
		return out, err
	}
	var install struct {
		Installation identifier `json:"installation"`
		ClientID     string     `json:"clientId"`
		ClientSecret string     `json:"clientSecret"`
	}
	if err := client.json(ctx, http.MethodPost, apiURL+"/open/v1/application-installations", admin, "install application", http.StatusCreated,
		map[string]any{"applicationId": application.ID, "scopes": scopes}, &install); err != nil {
		return out, err
	}
	if !safeID(project.ID) || !safeID(application.ID) || !safeID(install.Installation.ID) || install.ClientID == "" || install.ClientSecret == "" {
		return out, errors.New("application installation did not return the expected credentials and IDs")
	}
	out.grantPath = apiURL + "/open/v1/application-installations/" + install.Installation.ID + "/projects/" + project.ID
	if err := client.json(ctx, http.MethodPut, out.grantPath, admin, "grant project access", http.StatusOK,
		map[string]string{"role": "viewer"}, nil); err != nil {
		return out, err
	}
	var token struct {
		AccessToken string `json:"access_token"`
		TokenType   string `json:"token_type"`
	}
	form := url.Values{"grant_type": {"client_credentials"}, "scope": {strings.Join(scopes, " ")}}
	credential := "Basic " + base64.StdEncoding.EncodeToString([]byte(install.ClientID+":"+install.ClientSecret))
	if err := client.request(ctx, http.MethodPost, apiURL+"/oauth/token", credential, "issue scoped OAuth token",
		"application/x-www-form-urlencoded", strings.NewReader(form.Encode()), http.StatusOK, &token); err != nil {
		return out, err
	}
	if token.AccessToken == "" || !strings.EqualFold(token.TokenType, "Bearer") {
		return out, errors.New("OAuth token endpoint did not issue an application bearer token")
	}
	out.authorization, out.projectID, out.installation = "Bearer "+token.AccessToken, project.ID, install.Installation.ID
	return out, nil
}

func exerciseDelivery(ctx context.Context, client fixtureClient, admin string, app fixtureApplication) error {
	if _, err := addRecord(ctx, client, admin, app.projectID, "before activation"); err != nil {
		return err
	}
	const subscriptions = apiURL + "/open/v1/subscriptions"
	var created struct {
		Subscription  subscription `json:"subscription"`
		WebhookSecret string       `json:"webhookSecret"`
	}
	if err := client.json(ctx, http.MethodPost, subscriptions, app.authorization, "create callback subscription", http.StatusCreated,
		map[string]any{"installationId": app.installation, "projectId": app.projectID, "eventTypes": []string{"work_item.created"}, "endpointUrl": callbackURL}, &created); err != nil {
		return err
	}
	if !safeID(created.Subscription.ID) || created.Subscription.Status != "pending_verification" || created.WebhookSecret == "" {
		return errors.New("callback creation did not return a pending subscription and a one-time secret")
	}
	if err := client.json(ctx, http.MethodPut, controlURL+"/configure", admin, "configure the isolated receiver", http.StatusNoContent,
		map[string]string{"secret": created.WebhookSecret}, nil); err != nil {
		return err
	}
	path := subscriptions + "/" + created.Subscription.ID
	var active subscription
	if err := client.json(ctx, http.MethodPost, path+":verify", app.authorization, "verify signed HTTPS challenge", http.StatusOK, nil, &active); err != nil {
		return err
	}
	if active.ID != created.Subscription.ID || active.Status != "active" || active.StartCursor == "" {
		return errors.New("signed HTTPS challenge did not activate the expected subscription")
	}
	var publicList json.RawMessage
	if err := client.get(ctx, subscriptions+"?projectId="+url.QueryEscape(app.projectID), app.authorization, "read active subscriptions", http.StatusOK, &publicList); err != nil {
		return err
	}
	if bytes.Contains(publicList, []byte(`"webhookSecret"`)) || bytes.Contains(publicList, []byte(created.WebhookSecret)) {
		return errors.New("subscription list re-exposed one-time signing material")
	}
	state, err := receiverState(ctx, client, admin)
	if err != nil {
		return err
	}
	if state.Verifications != 1 || state.Rejected != 0 || len(state.Deliveries) != 0 {
		return errors.New("receiver did not independently verify exactly one signed challenge")
	}
	fmt.Println("Callback activated after independently verifying the signed HTTPS challenge. The signing secret was issued only on creation.")

	firstRecord, err := addRecord(ctx, client, admin, app.projectID, "retry on real 429")
	if err != nil {
		return err
	}
	first, err := observeDelivery(ctx, client, path, app.authorization, "retrying", "")
	if err != nil {
		return err
	}
	if !scheduledRetry(first) {
		return errors.New("first HTTP 429 did not schedule the requested retry or preserve delivery metadata")
	}
	success, err := observeDelivery(ctx, client, path, app.authorization, "delivered", first.ID)
	if err != nil {
		return err
	}
	state, err = receiverState(ctx, client, admin)
	if err != nil {
		return err
	}
	if success.AttemptCount != 2 || success.LastStatusCode != http.StatusNoContent || success.EventID != first.EventID ||
		len(state.Deliveries) != 2 || state.Rejected != 0 {
		return errors.New("receiver and callback delivery log disagree on HTTP 429-to-204 retry")
	}
	one, two := state.Deliveries[0], state.Deliveries[1]
	if one.ID != success.ID || two.ID != one.ID || one.EventID != first.EventID || two.EventID != one.EventID ||
		one.RecordID != firstRecord || two.RecordID != firstRecord || one.ProjectID != app.projectID || two.ProjectID != app.projectID ||
		one.Status != http.StatusTooManyRequests || two.Status != http.StatusNoContent || one.Digest != two.Digest ||
		two.ArrivedAt.Sub(one.ArrivedAt) < retryAfter {
		return errors.New("wire retry did not preserve its delivery and event identity, exact body, or Retry-After")
	}
	var eventPage feed[event]
	if err := client.get(ctx, path+"/events?cursor="+url.QueryEscape(active.StartCursor), app.authorization, "read matching pull event", http.StatusOK, &eventPage); err != nil {
		return err
	}
	if len(eventPage.Items) != 1 || eventPage.Items[0].ID != first.EventID || eventPage.Items[0].Resource.ID != firstRecord {
		return errors.New("event feed and HTTPS delivery disagree on activation watermark or event identity")
	}
	fmt.Println("The signed public event retried after HTTP 429 and arrived as HTTP 204 with unchanged delivery ID, event ID and body.")
	return exerciseRevocation(ctx, client, admin, app, path, first.ID)
}

func exerciseRevocation(ctx context.Context, client fixtureClient, admin string, app fixtureApplication, path, priorID string) error {
	secondRecord, err := addRecord(ctx, client, admin, app.projectID, "canceled after revocation")
	if err != nil {
		return err
	}
	pending, err := observeDelivery(ctx, client, path, app.authorization, "retrying", "")
	if err != nil {
		return err
	}
	if pending.ID == priorID || !scheduledRetry(pending) {
		return errors.New("second work item did not enter its own retry cycle")
	}
	if err := client.json(ctx, http.MethodDelete, app.grantPath, admin, "revoke application project grant", http.StatusNoContent, nil, nil); err != nil {
		return err
	}
	for _, suffix := range []string{"/deliveries", "/events"} {
		var denied struct{ Code string }
		if err := client.get(ctx, path+suffix, app.authorization, "verify application lost subscription access", http.StatusGone, &denied); err != nil {
			return err
		}
		if denied.Code != "event_subscription_revoked" {
			return errors.New("stale application access did not report subscription revocation")
		}
	}
	if _, err := addRecord(ctx, client, admin, app.projectID, "after project grant revocation"); err != nil {
		return err
	}
	canceled, err := observeDelivery(ctx, client, path, admin, "canceled", pending.ID)
	if err != nil {
		return err
	}
	state, err := receiverState(ctx, client, admin)
	if err != nil {
		return err
	}
	if canceled.EventID != pending.EventID || canceled.AttemptCount != 1 || canceled.NextAttemptAt != nil || canceled.FailureReason != "authorization_revoked" ||
		state.Verifications != 1 || state.Rejected != 0 || len(state.Deliveries) != 3 {
		return errors.New("revoked retry was not canceled or receiver observed unexpected traffic")
	}
	last := state.Deliveries[2]
	if last.ID != pending.ID || last.EventID != pending.EventID || last.RecordID != secondRecord || last.Status != http.StatusTooManyRequests {
		return errors.New("canceled delivery did not retain the expected original receiver attempt")
	}
	fmt.Println("Revoking the project grant closed application access, canceled the existing retry, and produced no additional receiver attempt.")
	return nil
}

func addRecord(ctx context.Context, client fixtureClient, admin, projectID, label string) (string, error) {
	var record identifier
	if err := client.json(ctx, http.MethodPost, apiURL+"/open/v1/projects/"+projectID+"/records", admin, "create fixture work item",
		http.StatusCreated, map[string]any{"typeId": "bug", "title": titlePrefix + label, "values": map[string]string{"bug_steps": stepsPrefix + label}}, &record); err != nil {
		return "", err
	}
	if !safeID(record.ID) {
		return "", errors.New("work item creation did not return its ID")
	}
	return record.ID, nil
}

func scheduledRetry(item delivery) bool {
	return safeID(item.ID) && safeID(item.EventID) && item.EventType == "work_item.created" && item.AttemptCount == 1 &&
		item.LastStatusCode == http.StatusTooManyRequests && item.LastAttemptAt != nil && item.NextAttemptAt != nil &&
		item.NextAttemptAt.Sub(*item.LastAttemptAt) >= retryAfter
}

func observeDelivery(ctx context.Context, client fixtureClient, path, authorization, status, id string) (delivery, error) {
	var found delivery
	err := waitFor(ctx, "observe "+status+" delivery", func() (bool, error) {
		var page feed[delivery]
		if err := client.get(ctx, path+"/deliveries", authorization, "read callback deliveries", http.StatusOK, &page); err != nil {
			return false, err
		}
		for _, item := range page.Items {
			if (id == "" || id == item.ID) && status == item.Status {
				found = item
				return true, nil
			}
		}
		return false, nil
	})
	return found, err
}

func receiverState(ctx context.Context, client fixtureClient, admin string) (receiverStatus, error) {
	var status receiverStatus
	err := client.get(ctx, controlURL+"/status", admin, "inspect independently observed receiver status", http.StatusOK, &status)
	return status, err
}

func waitFor(ctx context.Context, operation string, check func() (bool, error)) error {
	for {
		ok, err := check()
		if err != nil || ok {
			return err
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("%s timed out", operation)
		case <-time.After(300 * time.Millisecond):
		}
	}
}

var identifierPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,128}$`)
var errorCodePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,80}$`)

func safeID(id string) bool { return identifierPattern.MatchString(id) }

func (c fixtureClient) get(ctx context.Context, endpoint, auth, operation string, expected int, out any) error {
	return c.request(ctx, http.MethodGet, endpoint, auth, operation, "", nil, expected, out)
}

func (c fixtureClient) json(ctx context.Context, method, endpoint, auth, operation string, expected int, in, out any) error {
	if in == nil {
		return c.request(ctx, method, endpoint, auth, operation, "", nil, expected, out)
	}
	data, err := json.Marshal(in)
	if err != nil {
		return fmt.Errorf("%s could not encode JSON", operation)
	}
	return c.request(ctx, method, endpoint, auth, operation, "application/json", bytes.NewReader(data), expected, out)
}

func (c fixtureClient) request(ctx context.Context, method, endpoint, auth, operation, mediaType string, in io.Reader, expected int, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, endpoint, in)
	if err != nil || (req.URL.Host != "api:8080" && req.URL.Host != "receiver:8081") || req.URL.Scheme != "http" {
		return fmt.Errorf("%s requires an isolated fixture endpoint", operation)
	}
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	if mediaType != "" {
		req.Header.Set("Content-Type", mediaType)
	}
	response, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("%s could not contact its isolated service", operation)
	}
	defer response.Body.Close()
	body := io.LimitReader(response.Body, bodyLimit)
	if response.StatusCode != expected {
		var bad struct {
			Code  string `json:"code"`
			Error string `json:"error"`
		}
		_ = json.NewDecoder(body).Decode(&bad)
		if bad.Code == "" {
			bad.Code = bad.Error
		}
		if errorCodePattern.MatchString(bad.Code) {
			return fmt.Errorf("%s returned HTTP %d (%s), expected %d", operation, response.StatusCode, bad.Code, expected)
		}
		return fmt.Errorf("%s returned HTTP %d, expected %d", operation, response.StatusCode, expected)
	}
	if out != nil {
		if err := json.NewDecoder(body).Decode(out); err != nil {
			return fmt.Errorf("%s returned invalid JSON", operation)
		}
	}
	return nil
}
