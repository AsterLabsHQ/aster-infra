const definitionTabs = '[aria-label="模板业务定义"] [role="tab"]';
const projectTabs = '[aria-label="模板项目配置"] [role="tab"]';

export async function authorSoftwareTemplate(browser) {
  const selectDefinition = name => browser.click(definitionTabs, name);
  const click = name => browser.click('button', name);
  const selectEntry = name => browser.click('.config-nav button.config-type', name);

  await selectDefinition('字段管理');
  await click('添加字段');
  await browser.field('字段名称', '验收记录');

  await selectDefinition('角色管理');
  for (const role of ['研发负责人', '联合评审人', '发布责任人']) {
    await click('添加工作项角色');
    await browser.field('工作项角色名称', role);
    if (role === '联合评审人') await browser.click('label', '允许配置多个成员');
  }

  await selectDefinition('工作流管理');
  await click('添加工作流');
  await browser.field('工作流名称', '研发交付流程');
  await browser.pick('流程类型', '节点流程');
  for (const [category, title] of [['待开始', '待评审'], ['进行中', '交付中'], ['已完成', '已上线']]) {
    await browser.field(`${category}状态名称`, title);
  }
  for (const [name, start, done] of [['缺陷修复', '待修复', '已修复'], ['迭代执行', '已排期', '已完成迭代']]) {
    await click('添加工作流');
    await browser.field('工作流名称', name);
    await browser.field('状态名称', start);
    await click('添加状态');
    await browser.field('状态名称', done);
    await browser.pick('状态分类', '已完成');
    await browser.pick('起始状态', start);
    await browser.pick('目标状态', done);
    await click('添加流转');
  }

  await selectDefinition('工作项类型');
  for (const [type, workflow] of [['需求', '研发交付流程'], ['缺陷', '缺陷修复'], ['迭代', '迭代执行']]) {
    await click('添加工作项类型');
    await browser.field('工作项类型名称', type);
    await browser.pick('可用工作流', workflow);
  }
  await selectEntry('缺陷');
  await browser.pick('实例可见范围', '创建者、执行人和流程角色成员');
  await selectEntry('需求');
  await browser.pick('使用的空间字段', '验收记录');
  for (const role of ['研发负责人', '联合评审人', '发布责任人']) await browser.pick('可用角色', role);

  await selectDefinition('表单管理');
  await click('添加表单');
  await browser.field('表单名称', '会签验收表单');
  await browser.pick('使用场景', '流转');
  await browser.pick('表单字段', '验收记录');
  await browser.click('label', '验收记录必填');

  await selectDefinition('工作流管理');
  await selectEntry('研发交付流程');
  await browser.field('节点名称', '受理需求');
  await browser.pick('负责人角色', '研发负责人');
  for (const [title, role] of [['实现确认', '研发负责人'], ['联合会签', '联合评审人'], ['发布确认', '发布责任人']]) {
    await click('添加节点');
    await browser.field('节点名称', title);
    await browser.pick('负责人角色', role);
  }
  for (const [from, to] of [['受理需求', '实现确认'], ['受理需求', '联合会签'], ['实现确认', '发布确认'], ['联合会签', '发布确认']]) {
    await browser.pick('起始节点（连线）', from);
    await browser.pick('目标节点（连线）', to);
    await click('添加连线');
  }
  await browser.buttonByName('编辑节点 联合会签');
  await browser.pick('完成方式', '全部负责人会签');
  await browser.pick('节点表单', '会签验收表单');
  await browser.buttonByName('编辑节点 发布确认');
  await browser.pick('可退回节点', '受理需求');

  await selectDefinition('类型关联');
  for (const [name, reverse, source, target] of [
    ['关联缺陷', '归属需求', '需求', '缺陷'], ['迭代需求', '所属迭代', '迭代', '需求'],
  ]) {
    await click('添加类型关联');
    await browser.field('正向名称', name);
    await browser.field('反向名称', reverse);
    await browser.pick('来源工作项类型', source);
    await browser.pick('目标工作项类型', target);
  }

  await browser.click('[aria-label="模板配置"] [role="tab"]', '项目配置');
  await browser.click(projectTabs, '共享视图', true);
  for (const [name, status] of [['待评审需求清单', '待评审'], ['已上线需求清单', '已上线']]) {
    await click('添加共享视图');
    await browser.field('视图名称', name);
    const card = `[role="group"][aria-label="共享视图 ${name}"]`;
    await browser.pick('工作项范围', '需求', false, card);
    await browser.pick('状态筛选', status, false, card);
  }
  await browser.click(projectTabs, '项目模块', true);
  for (const [name, type, view] of [
    ['需求待评审', '需求', '待评审需求清单'], ['已上线需求', '需求', '已上线需求清单'],
    ['缺陷跟进', '缺陷'], ['迭代计划', '迭代'],
  ]) {
    await click('添加模块');
    await browser.field('模块名称', name);
    const card = `[role="group"][aria-label="模块 ${name}"]`;
    await browser.pick('工作项类型', type, false, card);
    if (view) await browser.pick('默认视图', view, false, card);
  }
}

export async function renameSoftwareReviewNode(browser) {
  await browser.click(definitionTabs, '工作流管理');
  await browser.click('.config-nav button.config-type', '研发交付流程');
  await browser.buttonByName('编辑节点 联合会签');
  await browser.field('节点名称', '联合会签（二版）');
}
