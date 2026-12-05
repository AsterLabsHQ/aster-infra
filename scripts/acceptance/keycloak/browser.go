// Command browser drives the pinned Keycloak test realm without installing a CA
// system-wide. It is only used by scripts/acceptance/keycloak.ps1.
package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"html"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httputil"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const callbackPath = "/open/v1/auth/oidc/callback"
const sessionPath = "/open/v1/auth/session"

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: fixture certs|discover|login FIXTURE_TLS_DIRECTORY")
		os.Exit(1)
	}
	if err := run(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(command, directory string) error {
	if command == "certs" {
		return certificates(directory)
	}
	ca, err := os.ReadFile(filepath.Join(directory, "ca.pem"))
	if err != nil {
		return err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(ca) {
		return errors.New("fixture CA could not be parsed")
	}
	jar, err := cookiejar.New(nil)
	if err != nil {
		return err
	}
	client := &http.Client{
		Transport:     &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}},
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
		Jar:           jar, Timeout: 5 * time.Second,
	}
	issuer := os.Getenv("ONES_OIDC_ISSUER")
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	if command == "discover" {
		return waitForOK(ctx, client, issuer+"/.well-known/openid-configuration", "Keycloak discovery")
	}
	if command != "login" {
		return errors.New("unknown browser fixture command")
	}
	return login(ctx, directory, client, issuer)
}

func certificates(directory string) error {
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
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "Ones isolated OIDC test CA"},
		NotBefore: now.Add(-time.Minute), NotAfter: now.Add(24 * time.Hour),
		KeyUsage: x509.KeyUsageCertSign, BasicConstraintsValid: true, IsCA: true,
	}
	caDER, err := x509.CreateCertificate(rand.Reader, ca, ca, &caKey.PublicKey, caKey)
	if err != nil {
		return err
	}
	server := &x509.Certificate{
		SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "Ones isolated OIDC test server"},
		NotBefore: ca.NotBefore, NotAfter: ca.NotAfter, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:    []string{"localhost", "host.docker.internal"}, IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1)},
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
		data       []byte
		mode       os.FileMode
	}{
		{"ca.pem", "CERTIFICATE", caDER, 0644},
		{"server.pem", "CERTIFICATE", serverDER, 0644},
		{"server.key", "PRIVATE KEY", keyDER, 0644},
	} {
		if err := os.WriteFile(filepath.Join(directory, file.name), pem.EncodeToMemory(&pem.Block{Type: file.kind, Bytes: file.data}), file.mode); err != nil {
			return err
		}
	}
	return nil
}

func waitForOK(ctx context.Context, client *http.Client, endpoint, label string) error {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		resp, err := client.Get(endpoint)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("timed out waiting for %s", label)
		case <-tick.C:
		}
	}
}

func login(ctx context.Context, directory string, client *http.Client, issuer string) error {
	apiHost := os.Getenv("ONES_KEYCLOAK_FIXTURE_HTTPS_ADDR")
	base := "https://" + apiHost
	upstream, err := url.Parse("http://" + os.Getenv("ONES_HTTP_ADDR"))
	if err != nil {
		return errors.New("invalid isolated Ones proxy upstream")
	}
	if err := waitForOK(ctx, client, upstream.String()+"/healthz", "Ones readiness"); err != nil {
		return err
	}
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	cert, err := tls.LoadX509KeyPair(filepath.Join(directory, "server.pem"), filepath.Join(directory, "server.key"))
	if err != nil {
		return errors.New("load the isolated HTTPS fixture certificate")
	}
	srv := &http.Server{Addr: apiHost, Handler: proxy, ReadHeaderTimeout: 5 * time.Second,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{cert}}}
	listener, err := net.Listen("tcp", apiHost)
	if err != nil {
		return fmt.Errorf("listen for the isolated HTTPS fixture: %w", err)
	}
	defer srv.Close()
	go srv.ServeTLS(listener, "", "")
	if err := waitForOK(ctx, client, base+"/healthz", "Ones HTTPS health check"); err != nil {
		return err
	}
	sessionURL := base + sessionPath
	if err := checkStatus(client, http.MethodGet, sessionURL, "", nil, http.StatusUnauthorized); err != nil {
		return fmt.Errorf("anonymous session: %w", err)
	}
	if _, err := authorize(client, base, issuer, os.Getenv("ONES_KEYCLOAK_FIXTURE_OTHER_TENANT"), false); err != nil {
		return fmt.Errorf("unbound tenant login: %w", err)
	}
	if err := checkStatus(client, http.MethodGet, sessionURL, "", nil, http.StatusUnauthorized); err != nil {
		return fmt.Errorf("unbound tenant session: %w", err)
	}
	tenantID := os.Getenv("ONES_KEYCLOAK_FIXTURE_TENANT")
	sessionCookie, err := authorize(client, base, issuer, tenantID, true)
	if err != nil {
		return fmt.Errorf("bound tenant login: %w", err)
	}
	response, err := client.Get(sessionURL)
	if err != nil {
		return errors.New("could not read the bound member session")
	}
	var session struct {
		TenantID  string    `json:"tenantId"`
		MemberID  string    `json:"memberId"`
		CSRFToken string    `json:"csrfToken"`
		ExpiresAt time.Time `json:"expiresAt"`
	}
	err = json.NewDecoder(io.LimitReader(response.Body, 1<<16)).Decode(&session)
	response.Body.Close()
	if response.StatusCode != http.StatusOK || err != nil || session.TenantID != tenantID ||
		session.MemberID != os.Getenv("ONES_KEYCLOAK_FIXTURE_MEMBER") || session.CSRFToken == "" || !session.ExpiresAt.After(time.Now()) {
		return fmt.Errorf("session does not match the linked tenant and member, HTTP %d", response.StatusCode)
	}
	if err := checkStatus(client, http.MethodDelete, sessionURL, "", nil, http.StatusForbidden); err != nil {
		return fmt.Errorf("logout CSRF check: %w", err)
	}
	if err := checkStatus(client, http.MethodDelete, sessionURL, session.CSRFToken, nil, http.StatusNoContent); err != nil {
		return fmt.Errorf("valid Ones logout: %w", err)
	}
	withoutJar := *client
	withoutJar.Jar = nil
	if err := checkStatus(&withoutJar, http.MethodGet, sessionURL, "", sessionCookie, http.StatusUnauthorized); err != nil {
		return fmt.Errorf("revoked Ones cookie replay: %w", err)
	}
	fmt.Println("Keycloak HTTPS authorization and required S256, unbound tenant rejection, linked member session and Ones logout passed.")
	return checkProviderLogout(ctx, client, base, issuer, tenantID)
}

func checkProviderLogout(ctx context.Context, client *http.Client, base, issuer, tenantID string) error {
	providerOrigin := strings.TrimSuffix(issuer, "/realms/ones-fixture")
	adminClient := *client
	adminClient.Jar = nil
	login, err := adminClient.PostForm(providerOrigin+"/realms/master/protocol/openid-connect/token", url.Values{
		"grant_type": {"password"}, "client_id": {"admin-cli"}, "username": {"ones-fixture-admin"},
		"password": {os.Getenv("ONES_KEYCLOAK_FIXTURE_ADMIN_PASSWORD")},
	})
	if err != nil {
		return errors.New("could not authenticate the disposable Keycloak administrator")
	}
	var token struct {
		AccessToken string `json:"access_token"`
	}
	err = json.NewDecoder(io.LimitReader(login.Body, 1<<16)).Decode(&token)
	login.Body.Close()
	if login.StatusCode != http.StatusOK || err != nil || token.AccessToken == "" {
		return fmt.Errorf("Keycloak administrator authentication returned HTTP %d", login.StatusCode)
	}
	adminURL := providerOrigin + "/admin/realms/ones-fixture"
	userURL := adminURL + "/users/" + url.PathEscape(os.Getenv("ONES_KEYCLOAK_FIXTURE_SUBJECT")) + "/sessions"
	before, err := providerSessionIDs(ctx, &adminClient, userURL, token.AccessToken)
	if err != nil {
		return err
	}
	createSession := func() (*http.Cookie, error) {
		browser := *client
		browser.Jar, err = cookiejar.New(nil)
		if err != nil {
			return nil, err
		}
		return authorize(&browser, base, issuer, tenantID, true)
	}
	targetCookie, err := createSession()
	if err != nil {
		return fmt.Errorf("provider logout target login: %w", err)
	}
	afterTarget, err := providerSessionIDs(ctx, &adminClient, userURL, token.AccessToken)
	if err != nil {
		return err
	}
	targetID, err := addedProviderSession(before, afterTarget)
	if err != nil {
		return err
	}
	otherCookie, err := createSession()
	if err != nil {
		return fmt.Errorf("independent provider session login: %w", err)
	}
	withBoth, err := providerSessionIDs(ctx, &adminClient, userURL, token.AccessToken)
	if err != nil {
		return err
	}
	if _, err := addedProviderSession(afterTarget, withBoth); err != nil {
		return err
	}
	if err := checkStatus(&adminClient, http.MethodGet, base+sessionPath, "", targetCookie, http.StatusOK); err != nil {
		return fmt.Errorf("target before provider logout: %w", err)
	}
	if err := checkStatus(&adminClient, http.MethodGet, base+sessionPath, "", otherCookie, http.StatusOK); err != nil {
		return fmt.Errorf("independent session before provider logout: %w", err)
	}
	logout, err := providerAdminRequest(ctx, &adminClient, http.MethodDelete, adminURL+"/sessions/"+url.PathEscape(targetID), token.AccessToken)
	if err != nil {
		return err
	}
	logout.Body.Close()
	if logout.StatusCode != http.StatusNoContent {
		return fmt.Errorf("Keycloak provider logout returned HTTP %d", logout.StatusCode)
	}
	if err := checkStatus(&adminClient, http.MethodGet, base+sessionPath, "", targetCookie, http.StatusUnauthorized); err != nil {
		return fmt.Errorf("target after provider logout: %w", err)
	}
	if err := checkStatus(&adminClient, http.MethodGet, base+sessionPath, "", otherCookie, http.StatusOK); err != nil {
		return fmt.Errorf("independent session after provider logout: %w", err)
	}
	fmt.Println("Keycloak back-channel logout revoked only the targeted provider session for the same member.")
	return nil
}

func providerAdminRequest(ctx context.Context, client *http.Client, method, endpoint, token string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, method, endpoint, nil)
	if err != nil {
		return nil, errors.New("could not build the isolated Keycloak administration request")
	}
	request.Header.Set("Authorization", "Bearer "+token)
	response, err := client.Do(request)
	if err != nil {
		return nil, errors.New("isolated Keycloak administration request did not complete")
	}
	return response, nil
}

func providerSessionIDs(ctx context.Context, client *http.Client, endpoint, token string) (map[string]bool, error) {
	response, err := providerAdminRequest(ctx, client, http.MethodGet, endpoint, token)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	var sessions []struct{ ID string }
	if response.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(response.Body, 1<<16)).Decode(&sessions) != nil {
		return nil, fmt.Errorf("Keycloak user session listing returned HTTP %d", response.StatusCode)
	}
	ids := make(map[string]bool, len(sessions))
	for _, session := range sessions {
		if session.ID == "" || ids[session.ID] {
			return nil, errors.New("Keycloak returned an empty or duplicate provider session ID")
		}
		ids[session.ID] = true
	}
	return ids, nil
}

func addedProviderSession(before, after map[string]bool) (string, error) {
	if len(after) == len(before)+1 {
		for id := range before {
			if !after[id] {
				return "", errors.New("a preceding Keycloak provider session disappeared")
			}
		}
		for id := range after {
			if !before[id] {
				return id, nil
			}
		}
	}
	return "", errors.New("fresh cookie jar did not create exactly one additional provider session")
}

var loginAction = regexp.MustCompile(`<form\b[^>]*\bid="kc-form-login"[^>]*\baction="([^"]+)"`)

func authorize(client *http.Client, base, issuer, tenantID string, bound bool) (*http.Cookie, error) {
	response, err := client.Get(base + "/open/v1/auth/oidc/start?" + url.Values{"tenantId": {tenantID}}.Encode())
	if err != nil {
		return nil, errors.New("could not start member login")
	}
	response.Body.Close()
	location, err := response.Location()
	if err != nil || response.StatusCode != http.StatusFound || !strings.HasPrefix(location.String(), issuer+"/protocol/openid-connect/auth?") {
		return nil, fmt.Errorf("unexpected authorization redirect, HTTP %d", response.StatusCode)
	}
	params := location.Query()
	if params.Get("code_challenge_method") != "S256" || len(params.Get("code_challenge")) != 43 ||
		params.Get("state") == "" || params.Get("nonce") == "" || params.Get("redirect_uri") != base+callbackPath {
		return nil, errors.New("authorization request did not include the expected S256 challenge, state, nonce and callback")
	}
	if !bound {
		if err := checkRequiredPKCE(client, location, base+callbackPath); err != nil {
			return nil, err
		}
	}
	response, err = client.Get(location.String())
	if err != nil {
		return nil, errors.New("could not open Keycloak authorization")
	}
	if response.StatusCode == http.StatusOK {
		page, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
		response.Body.Close()
		match := loginAction.FindSubmatch(page)
		if err != nil || len(match) != 2 {
			return nil, errors.New("Keycloak login form was not found in the pinned test theme")
		}
		action := html.UnescapeString(string(match[1]))
		if !strings.HasPrefix(action, issuer+"/login-actions/authenticate?") {
			return nil, errors.New("Keycloak form does not post to the fixture issuer")
		}
		response, err = client.PostForm(action, url.Values{
			"username": {"ones-fixture"}, "password": {os.Getenv("ONES_KEYCLOAK_FIXTURE_USER_PASSWORD")},
		})
		if err != nil {
			return nil, errors.New("could not submit Keycloak test credentials")
		}
	}
	response.Body.Close()
	callback, err := response.Location()
	if err != nil || (response.StatusCode != http.StatusFound && response.StatusCode != http.StatusSeeOther) ||
		!strings.HasPrefix(callback.String(), base+callbackPath+"?") || callback.Query().Get("code") == "" ||
		callback.Query().Get("state") != params.Get("state") || callback.Query().Get("iss") != issuer {
		return nil, fmt.Errorf("Keycloak did not return an authorization code, HTTP %d", response.StatusCode)
	}
	callbackResponse, err := client.Get(callback.String())
	if err != nil {
		return nil, errors.New("could not reach the Ones callback")
	}
	defer callbackResponse.Body.Close()
	if !bound {
		var problem struct {
			Code string `json:"code"`
		}
		err := json.NewDecoder(io.LimitReader(callbackResponse.Body, 1<<16)).Decode(&problem)
		if callbackResponse.StatusCode != http.StatusForbidden || err != nil || problem.Code != "member_identity_not_bound" {
			return nil, fmt.Errorf("expected unbound member rejection, HTTP %d", callbackResponse.StatusCode)
		}
		return nil, nil
	}
	if callbackResponse.StatusCode != http.StatusNoContent {
		return nil, fmt.Errorf("Ones did not accept the bound identity, HTTP %d", callbackResponse.StatusCode)
	}
	for _, cookie := range callbackResponse.Cookies() {
		if cookie.Name == "__Host-ones_session" && cookie.Value != "" && cookie.Secure && cookie.HttpOnly && cookie.Path == "/" &&
			cookie.Domain == "" && cookie.SameSite == http.SameSiteLaxMode {
			return cookie, nil
		}
	}
	return nil, errors.New("bound login did not set the expected secure host-only session cookie")
}

func checkRequiredPKCE(client *http.Client, authorizeURL *url.URL, callback string) error {
	withoutChallenge := *authorizeURL
	query := withoutChallenge.Query()
	query.Del("code_challenge")
	query.Del("code_challenge_method")
	withoutChallenge.RawQuery = query.Encode()
	response, err := client.Get(withoutChallenge.String())
	if err != nil {
		return errors.New("could not verify Keycloak rejects missing PKCE")
	}
	response.Body.Close()
	location, err := response.Location()
	if err != nil || response.StatusCode != http.StatusFound || !strings.HasPrefix(location.String(), callback+"?") ||
		location.Query().Get("error") != "invalid_request" || !strings.Contains(location.Query().Get("error_description"), "code_challenge") {
		return fmt.Errorf("Keycloak did not reject the request without its S256 challenge, HTTP %d", response.StatusCode)
	}
	return nil
}

func checkStatus(client *http.Client, method, endpoint, csrf string, cookie *http.Cookie, want int) error {
	req, err := http.NewRequest(method, endpoint, nil)
	if err != nil {
		return errors.New("could not build the session request")
	}
	if csrf != "" {
		req.Header.Set("X-CSRF-Token", csrf)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	response, err := client.Do(req)
	if err != nil {
		return errors.New("could not send the session request")
	}
	response.Body.Close()
	if response.StatusCode != want {
		return fmt.Errorf("HTTP %d, expected %d", response.StatusCode, want)
	}
	return nil
}
