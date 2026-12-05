const businessTabs = '[aria-label="模板业务定义"] [role="tab"]'
const projectTabs = '[aria-label="模板项目配置"] [role="tab"]'

async function ensureChecked(browser, label) {
  await browser.waitFor(label => {
    const input = [...document.querySelectorAll('input[type="checkbox"]')].find(input =>
      input.getClientRects().length && !input.matches(':disabled') &&
      [...(input.labels ?? [])].some(element => element.innerText.trim() === label))
    if (!input) return false
    if (!input.checked) input.click()
    return input.checked
  }, label)
}

async function addVisibilityRule(admin) {
  await admin.click('.config-main button[aria-expanded="false"]', '实例可见规则')
  await admin.click('.config-main button', '添加可见规则')
}

export async function authorContentTemplate(admin) {
  const category = '资产分类'
  const fieldNames = [category, '评审意见', '保密资产', '制作报价']
  const roleNames = ['建模负责人', '绑定负责人', '制作统筹', '终审人']
  const flow = '资产制作评审'
  const form = '制作终审表单'

  for (const type of ['资产', '镜头', '建模任务', '绑定任务']) {
    await admin.click('button', '添加工作项类型')
    await admin.field('工作项类型名称', type)
    if (type.endsWith('任务')) await ensureChecked(admin, '可作为子任务类型')
  }

  await admin.click(businessTabs, '字段管理')
  for (const [name, kind] of [[category, '单选'], ['评审意见', '文本'], ['保密资产', '开关'], ['制作报价', '数字']]) {
    await admin.click('button', '添加字段')
    await admin.field('字段名称', name)
    await admin.pick('字段类型', kind)
    if (name === category) {
      for (const [index, option] of ['角色', '道具'].entries()) {
        await admin.click('button', '添加选项')
        await admin.field(`选项 ${index + 1}`, option)
      }
    }
  }

  await admin.click(businessTabs, '角色管理')
  for (const [index, role] of roleNames.entries()) {
    await admin.click('button', '添加工作项角色')
    await admin.field('工作项角色名称', role)
    if (index === 0 || index === 3) await ensureChecked(admin, '允许配置多个成员')
  }

  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', '资产')
  for (const role of roleNames) await admin.pick('可用角色', role)
  for (const field of fieldNames) await admin.pick('使用的空间字段', field)
  await ensureChecked(admin, `${category}必填`)
  await addVisibilityRule(admin)
  await admin.field('规则名称', '限制保密资产')
  await admin.pick('条件字段 1', '保密资产')
  await admin.pick('条件值 1', '是')
  await ensureChecked(admin, '要求是工作项参与人')

  await admin.click(businessTabs, '表单管理')
  await admin.click('button', '添加表单')
  await admin.field('表单名称', form)
  await admin.pick('适用工作项类型', '资产')
  await admin.pick('使用场景', '流转')
  await admin.pick('表单字段', '评审意见')
  await ensureChecked(admin, '评审意见必填')

  await admin.click(businessTabs, '工作流管理')
  await admin.click('button', '添加工作流')
  await admin.field('工作流名称', flow)
  await admin.pick('流程类型', '节点流程')
  const [kickoff, mesh, rigging, signoff] = ['启动制作', '检查模型', '检查绑定', '连贯终审']
  for (const [index, [node, role]] of [[kickoff, roleNames[2]], [mesh, roleNames[0]],
    [rigging, roleNames[3]], [signoff, roleNames[3]]].entries()) {
    if (index) await admin.click('button', '添加节点')
    await admin.field('节点名称', node)
    await admin.pick('负责人角色', role)
  }
  await admin.pick('完成方式', '全部负责人会签')
  await admin.pick('节点表单', form)
  for (const [from, to] of [[kickoff, mesh], [kickoff, rigging], [mesh, signoff], [rigging, signoff]]) {
    await admin.pick('起始节点（连线）', from)
    await admin.pick('目标节点（连线）', to)
    await admin.click('button', '添加连线')
  }

  await admin.click(businessTabs, '工作项类型')
  await admin.click('button.config-type', '资产')
  await admin.pick('可用工作流', flow)

  await admin.click(businessTabs, '类型关联')
  for (const [name, reverse, source, target, option] of [
    ['出场角色', '角色出现镜头', '镜头', '资产', '角色'], ['使用道具', '道具出现镜头', '镜头', '资产', '道具'],
    ['建模工序', '建模所属资产', '资产', '建模任务'], ['绑定工序', '绑定所属资产', '资产', '绑定任务'],
  ]) {
    await admin.click('button', '添加类型关联')
    await admin.field('正向名称', name)
    await admin.field('反向名称', reverse)
    await admin.pick('来源工作项类型', source)
    await admin.pick('目标工作项类型', target)
    if (option) {
      await admin.pick('目标筛选字段', category)
      await admin.pick('允许的目标选项', option)
    }
  }

  await admin.click(businessTabs, '工作项类型')
  for (const [type, relation, role] of [['建模任务', '建模所属资产', roleNames[0]], ['绑定任务', '绑定所属资产', roleNames[1]]]) {
    await admin.click('button.config-type', type)
    await addVisibilityRule(admin)
    await admin.field('规则名称', '资产工序角色可见')
    await admin.pick('匹配方式', '所有工作项')
    await admin.click('button', '添加关联参与条件')
    await admin.pick('关联方向 1', `${relation} · 资产`)
    await admin.pick('关联工作项角色 1', role)
  }

  await admin.click(businessTabs, '关联汇总')
  for (const [name, sum] of [['出场角色数', false], ['出场角色报价合计', true]]) {
    await admin.click('button', '添加关联汇总')
    await admin.field('汇总名称', name)
    await admin.pick('起始工作项类型', '镜头')
    await admin.pick('添加路径', '出场角色 → 资产（正向）')
    if (sum) {
      await admin.pick('汇总方式', '数字求和')
      await admin.pick('求和字段', '制作报价')
    }
  }

  await admin.click('[aria-label="模板配置"] [role="tab"]', '项目配置')
  await admin.click('button', '添加模块')
  await admin.field('模块名称', '镜头跟踪')
  await admin.pick('工作项类型', '镜头', false, '[role="group"][aria-label="模块 镜头跟踪"]')

  await admin.click(projectTabs, '任务模板', true)
  await admin.click('button', '添加任务模板')
  await admin.field('模板名称', '角色制作工序', '[role="group"][aria-label="任务模板 未命名模板"]')
  const taskTemplate = '[role="group"][aria-label="任务模板 角色制作工序"]'
  await admin.pick('可套用的工作项类型', '资产', false, taskTemplate)
  for (const [index, [name, type, role, relation]] of [
    ['阿岚建模', '建模任务', roleNames[0], '建模所属资产'],
    ['阿岚绑定', '绑定任务', roleNames[1], '绑定所属资产'],
  ].entries()) {
    if (index) await admin.click('button', '添加子任务')
    await admin.field('子任务名称', name, taskTemplate)
    const task = `section[aria-label="子任务 ${name}"]`
    await admin.pick('子任务类型', type, false, task)
    await admin.pick('从父工作项指派角色', role, false, task)
    if (index) await admin.pick('前置任务', '阿岚建模', false, task)
    await admin.click(`${task} button`, '添加自动关联')
    await admin.pick('关联方向 1', `${relation} · 资产`, false, task)
  }
}
