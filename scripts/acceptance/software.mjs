import assert from 'node:assert/strict';
import { startPilot } from './harness.mjs';
import { authorSoftwareTemplate, renameSoftwareReviewNode } from './software-authoring.mjs';

const pilot = await startPilot('software');
const { api, page, suffix } = pilot;
const templateName = `交付验收模板 ${suffix}`;
const projectName = `软件交付验收 ${suffix}`;
const storyTitle = '需求 · 导出审计明细';
const memberRoles = ['memberA', 'memberB', 'viewer'];
const browsers = [];
let navigation = 0;

function idByName(values, name) {
  const entry = values.find(item => item.name === name);
  assert.ok(entry?.id, `Missing configured item ${name}`);
  return entry.id;
}

async function openTemplateLibrary(browser, spaceName) {
  await browser.navigate(`/?acceptance=${++navigation}`);
  await browser.click('aside button', '项目模板');
  await browser.pick('当前空间', spaceName);
}

async function publishTemplate(browser, version) {
  await browser.click('button', '发布预检');
  await browser.hasText('发布预检通过');
  await browser.click('button', '发布模板');
  await browser.click('button', '确认发布');
  await browser.hasText(`已发布「${templateName}」版本 ${version}`);
}

async function openProject(browser) {
  await browser.navigate(`/?acceptance=${++navigation}`);
  await browser.pick('当前项目', projectName);
  await browser.hasText('全部工作项');
}

async function openNodeFlow(browser, title = storyTitle) {
  await openProject(browser);
  await browser.click('button.record-name', title);
  await browser.click('label', '节点流程');
  await browser.hasText('模板定义版本');
}

async function confirmNode(browser, name, proof) {
  await browser.buttonByName(`确认节点 ${name}`);
  if (proof) {
    await browser.field('验收记录', proof);
  }
  await browser.click('button', '提交确认');
  await browser.waitFor(() => !document.querySelector('button[aria-label="关闭流程操作"]'));
}

try {
  const identities = Object.fromEntries(await Promise.all(memberRoles.map(async role =>
    [role, await api('GET', '/me', undefined, { role })])));
  assert.equal(new Set(memberRoles.map(role => identities[role].id)).size, 3);
  const admin = await page('admin');
  const a = await page('memberA');
  const b = await page('memberB');
  const viewer = await page('viewer');
  browsers.push(admin, a, b, viewer);
  const spaceName = `软件交付空间 ${suffix}`;
  await admin.navigate();
  await admin.click('aside button', '项目模板');
  await admin.click('button', '新建空间');
  await admin.field('空间名称', spaceName);
  await admin.click('button', '创建空间');
  await admin.hasText(`${spaceName}的项目模板`);
  const space = (await api('GET', '/spaces')).items.find(item => item.name === spaceName);
  assert.ok(space);
  const empty = await api('GET', `/spaces/${space.id}/configuration/draft`);
  assert.deepEqual(empty.types, []);
  await openTemplateLibrary(admin, space.name);
  await admin.click('button', '新建模板');
  await admin.field('模板名称', templateName);
  await admin.click('button', '创建模板草稿');
  await admin.hasText(`编辑模板草稿 · ${templateName}`);
  const selectedTemplate = (await api('GET', '/templates/drafts')).items.find(item => item.name === templateName);
  assert.ok(selectedTemplate?.independentDefinitions);
  const templatePath = `/templates/${selectedTemplate.id}`;
  const blank = await api('GET', `${templatePath}/draft`);
  assert.deepEqual(blank.definition.types, []);
  await authorSoftwareTemplate(admin);
  await admin.field('模板说明', '配置化研发交付、双人会签与迭代追踪');
  await admin.click('button', '保存草稿');
  await admin.hasText('已保存草稿修订');
  const { definition: definition } = await api('GET', `${templatePath}/draft`);
  const requirementId = idByName(definition.types, '需求');
  const defectId = idByName(definition.types, '缺陷');
  const iterationId = idByName(definition.types, '迭代');
  const defectsRelationId = idByName(definition.relations, '关联缺陷');
  const iterationsRelationId = idByName(definition.relations, '迭代需求');
  const proofId = idByName(definition.fields, '验收记录');
  const delivery = definition.workflows.find(item => item.name === '研发交付流程');
  const repair = definition.workflows.find(item => item.name === '缺陷修复');
  const readyStatusId = idByName(delivery.statuses, '待评审');
  const releasedStatusId = idByName(delivery.statuses, '已上线');
  const fixedStatusId = idByName(repair.statuses, '已修复');
  const nodes = delivery.nodeFlow.nodes;
  const intakeId = idByName(nodes, '受理需求');
  const implementationId = idByName(nodes, '实现确认');
  const qualityId = idByName(nodes, '联合会签');
  const shipId = idByName(nodes, '发布确认');
  const leadId = idByName(definition.roles, '研发负责人');
  const reviewerId = idByName(definition.roles, '联合评审人');
  const releaseId = idByName(definition.roles, '发布责任人');
  console.log('software: created an empty space and authored the entire template draft in the browser');
  await publishTemplate(admin, 1);
  await admin.click('button', '按此版本新建项目');
  await admin.field('项目名称', projectName);
  await admin.click('button', '建项预检');
  await admin.hasText('预检通过，可以创建项目。');
  await admin.click('button', '创建项目');
  await admin.waitFor(name => [...document.querySelectorAll('input')].some(input =>
    input.value === name && [...(input.labels ?? [])].some(label => label.innerText.trim() === '当前项目')), projectName);
  const project = (await api('GET', '/projects')).items.find(item => item.name === projectName);
  assert.equal(project?.templateRevision, 1);
  const path = `/projects/${project.id}`;
  assert.deepEqual((await api('GET', `${path}/records`)).items, []);
  const initial = await api('GET', `${path}/configuration`);
  const installedViews = (await api('GET', `${path}/views`)).items;
  assert.equal(installedViews.find(view => view.id === initial.modules.find(item => item.name === '需求待评审').defaultViewId)?.statusId, readyStatusId);
  assert.equal(installedViews.find(view => view.id === initial.modules.find(item => item.name === '已上线需求').defaultViewId)?.statusId, releasedStatusId);
  for (const role of memberRoles) {
    await api('PUT', `${path}/members/${identities[role].id}`, { role: role === 'viewer' ? 'viewer' : 'editor' });
  }
  const roles = { [leadId]: [identities.memberA.id], [reviewerId]: [identities.memberA.id, identities.memberB.id], [releaseId]: [identities.memberB.id] };
  const story = await api('POST', `${path}/records`, { typeId: requirementId, title: storyTitle, roleAssignments: roles });
  const storyPath = `${path}/records/${story.id}`;
  const iteration = await api('POST', `${path}/records`, { typeId: iterationId, title: '迭代 · 六月交付' });
  await api('POST', `${path}/links`, { relationId: iterationsRelationId, sourceId: iteration.id, targetId: story.id });

  const defects = [];
  for (const [browser, role, title] of [[a, 'memberA', '缺陷 · CSV 编码错误'], [b, 'memberB', '缺陷 · 日期筛选偏移']]) {
    await openProject(browser);
    await browser.click('aside button', '缺陷跟进');
    await browser.click('button', '新建工作项');
    await browser.field('名称', title);
    await browser.pick('执行人员', identities[role].name);
    await browser.click('button', '创建');
    await browser.buttonByName('关闭工作项详情');
    await browser.click('button.record-name', title);
    await browser.pick('状态', '已修复');
    await browser.click('button', '保存变更');
    await browser.waitFor(title => [...document.querySelectorAll('button.record-name')].some(button =>
      button.innerText.trim() === title && button.closest('tr')?.innerText.includes('已修复')), title);
    const defect = (await api('GET', `${path}/records`)).items.find(item => item.title === title);
    assert.equal(defect?.typeId, defectId);
    assert.equal(defect.status, fixedStatusId);
    assert.deepEqual(defect.assigneeIds, [identities[role].id]);
    await api('POST', `${path}/links`, { relationId: defectsRelationId, sourceId: story.id, targetId: defect.id });
    defects.push(defect);
  }
  const linkIDs = async (recordPath, role, relationId) => (await api('GET', `${recordPath}/links?relationId=${relationId}`, undefined, { role })).items.map(link => link.record.id).sort();
  assert.deepEqual(await linkIDs(storyPath, 'admin', defectsRelationId), defects.map(item => item.id).sort());
  assert.deepEqual(await linkIDs(storyPath, 'memberA', defectsRelationId), [defects[0].id]);
  assert.deepEqual(await linkIDs(storyPath, 'viewer', defectsRelationId), []);
  assert.deepEqual(await linkIDs(storyPath, 'admin', iterationsRelationId), [iteration.id]);
  await api('GET', `${path}/records/${defects[0].id}`, undefined, { role: 'memberB', status: 404 });
  console.log('software: published and adopted an independent template, then two members created and fixed separate linked defects');

  const flow = role => api('GET', `${storyPath}/node-flow`, undefined, { role });
  const nodeState = (tracking, id) => tracking.nodes.find(item => item.nodeId === id);
  await openNodeFlow(a);
  await confirmNode(a, '受理需求');
  const parallel = await flow('admin');
  assert.equal(nodeState(parallel, qualityId).state, 'active');
  assert.equal(nodeState(parallel, implementationId).state, 'active');
  await openNodeFlow(viewer);
  await viewer.hasText('联合会签');
  assert.equal(await viewer.evaluate(() => [...document.querySelectorAll('button')].some(button => button.getAttribute('aria-label') === '确认节点 联合会签')), false);
  const qualityPath = `${storyPath}/node-flow/nodes/${qualityId}:act`;
  await api('POST', qualityPath, { action: 'confirm', revision: parallel.revision, attempt: nodeState(parallel, qualityId).attempt }, { role: 'viewer', status: 403 });
  await confirmNode(a, '联合会签');
  const firstVote = await flow('admin');
  assert.deepEqual(nodeState(firstVote, qualityId).confirmedMemberIds, [identities.memberA.id]);
  assert.equal(nodeState(firstVote, qualityId).state, 'active');
  const historyIds = async () => (await api('GET', `${storyPath}/history`)).items.map(item => item.id);
  const beforeRejectedVote = await historyIds();
  await api('POST', qualityPath, { action: 'confirm', revision: parallel.revision, attempt: nodeState(parallel, qualityId).attempt }, { role: 'memberB', status: 409 });
  assert.equal((await flow('admin')).revision, firstVote.revision);
  assert.deepEqual(await historyIds(), beforeRejectedVote);
  await openNodeFlow(b);
  await b.buttonByName('确认节点 联合会签');
  await b.hasText('会签验收表单');
  await b.field('验收记录', '两名评审已核对筛选与编码');
  await b.click('button', '提交确认');
  await b.waitFor(() => !document.querySelector('button[aria-label="关闭流程操作"]'));
  const secondVote = await flow('admin');
  assert.equal(nodeState(secondVote, qualityId).state, 'completed');
  assert.equal(nodeState(secondVote, shipId).state, 'inactive');
  assert.equal((await api('GET', storyPath)).values[proofId], '两名评审已核对筛选与编码');
  await openNodeFlow(a);
  await confirmNode(a, '实现确认');
  assert.equal(nodeState(await flow('admin'), shipId).state, 'active');
  await openNodeFlow(b);
  await b.buttonByName('退回节点 发布确认');
  await b.pick('退回到', '受理需求');
  await b.field('退回原因', '补验空白筛选');
  await b.click('button', '确认退回');
  await b.hasText('补验空白筛选');
  const returned = await flow('admin');
  assert.equal(nodeState(returned, intakeId).attempt, 2);
  assert.equal(nodeState(returned, intakeId).state, 'active');
  assert.ok(returned.attempts.some(attempt => attempt.nodeId === shipId && attempt.returnReason === '补验空白筛选'));
  const recordAudit = (await api('GET', `${storyPath}/history`)).items;
  assert.ok(recordAudit.some(entry => entry.type === 'work_item.node_returned' && entry.actor.id === identities.memberB.id));
  console.log('software: verified actual viewer denial, stale vote rollback, last-vote form, parallel join and return');

  await openTemplateLibrary(admin, space.name);
  await admin.buttonByName(`编辑草稿 ${templateName}`);
  await renameSoftwareReviewNode(admin);
  await admin.click('button', '保存草稿');
  await admin.hasText('已保存草稿修订');
  await publishTemplate(admin, 2);
  await openProject(admin);
  await admin.click('aside button', '项目设置');
  await admin.click('button', '升级项目模板');
  await admin.pick('目标模板版本', '版本 2');
  await admin.click('button', '预览升级');
  await admin.hasText('预览通过，可以升级所选配置。');
  await admin.click('button', '确认升级');
  await admin.hasText('已应用模板版本 2');
  assert.equal((await api('GET', `${path}/configuration`)).definitionSource.templateRevision, 2);
  const newStory = await api('POST', `${path}/records`, { typeId: requirementId, title: '二版需求 · 导出预览', roleAssignments: roles });
  assert.equal((await flow('admin')).definitionSource.templateRevision, 1);
  assert.equal((await api('GET', `${path}/records/${newStory.id}/node-flow`)).definitionSource.templateRevision, 2);
  await openNodeFlow(a);
  await a.hasText('模板定义版本 1');
  await confirmNode(a, '受理需求');
  assert.equal(nodeState(await flow('admin'), qualityId).attempt, 2);
  await openNodeFlow(a, newStory.title);
  await a.hasText('模板定义版本 2');
  await a.hasText('联合会签（二版）');
  await openNodeFlow(a);
  await confirmNode(a, '联合会签');
  await confirmNode(a, '实现确认');
  await openNodeFlow(b);
  await confirmNode(b, '联合会签', '空白筛选已补验');
  await confirmNode(b, '发布确认');
  assert.equal((await api('GET', storyPath)).status, releasedStatusId);
  assert.equal((await flow('admin')).definitionSource.templateRevision, 1);
  await openProject(admin);
  await admin.click('aside button', '需求待评审');
  await admin.waitFor((pending, shipped) => {
    const names = [...document.querySelectorAll('button.record-name')].map(button => button.innerText.trim());
    return names.includes(pending) && !names.includes(shipped);
  }, newStory.title, storyTitle);
  await admin.click('aside button', '已上线需求');
  await admin.waitFor((pending, shipped) => {
    const names = [...document.querySelectorAll('button.record-name')].map(button => button.innerText.trim());
    return !names.includes(pending) && names.includes(shipped);
  }, newStory.title, storyTitle);
  const historicalInput = { name: `软件交付历史模板复用 ${suffix}`, spaceId: space.id, templateId: selectedTemplate.id, templateRevision: 1 };
  const historicalPreview = await api('POST', '/projects:preview', historicalInput);
  assert.ok(historicalPreview.canCreate);
  const sibling = await api('POST', '/projects', { ...historicalInput, previewHash: historicalPreview.previewHash });
  const siblingPath = `/projects/${sibling.id}`;
  const siblingConfig = await api('GET', `${siblingPath}/configuration`);
  assert.equal(siblingConfig.definitionSource.templateRevision, 1);
  assert.deepEqual((await api('GET', `${siblingPath}/records`)).items, []);
  await api('GET', `${siblingPath}/workspace`, undefined, { role: 'memberA', status: 404 });
  const siblingViews = (await api('GET', `${siblingPath}/views`)).items;
  const currentViews = (await api('GET', `${path}/views`)).items;
  for (const name of ['需求待评审', '已上线需求']) {
    const viewId = siblingConfig.modules.find(item => item.name === name)?.defaultViewId;
    assert.ok(siblingViews.some(item => item.id === viewId));
    assert.ok(!currentViews.some(item => item.id === viewId));
  }
  for (const browser of browsers) browser.assertHealthy();
  console.log('software: v2 adopted in browser, v1 work finished on its pin, new work used v2, and module views separated both records');
  console.log('software: historical v1 instantiated independently with empty records and fresh view IDs');
} catch (error) {
  for (const browser of browsers) {
    try { browser.assertHealthy(); } catch (failure) { console.error(failure); }
  }
  throw error;
} finally {
  await pilot.close();
}
