'use strict';
// The English of the texts that only this page has; the others are in ../i18n.js, which this adds to.
// What a team may be called is only looked up in the old table: a member named “应用” is not the button “Apply”.
const NAMES = { ...EN };
Object.assign(EN, {
  // the sidebar
  '搜索项目': 'Search projects', '没有匹配的项目': 'No matching projects', '归档': 'Archive', '已归档': 'Archived', '撤销': 'Undo', '{name} 已归档': '{name} is archived', '{name} 已恢复': '{name} is restored',
  '归档 {name}？正在运行的步骤会立即中断，进度保留，恢复后接着做。': 'Archive {name}? Steps that are running stop at once. Progress is kept and work continues when you restore it.',
  '全部项目': 'All projects', '已暂停': 'Paused', '{n} 项待确认': '{n} to confirm', '{n} 个 agent 运行中': 'Agents running: {n}', '运行中': 'Running', '待确认': 'To confirm', '{name} 已停用': '{name} is off', '{time} 继续': 'Continues {time}',
  '撤回上线': 'Undo release', '已撤回上线': 'Undone', '撤回这次上线？项目会恢复到这次上线前的内容，之后的其他改动保留。': 'Undo this release? The project goes back to what it was before it. Other changes made since then stay.',
  '消息 #{n}': 'Message #{n}', '重启后继续': 'Goes on after a restart',
  '读取': 'Reading', '修改': 'Editing', '搜索': 'Searching', '查阅': 'Looking up', '与团队同步': 'Syncing with the team', '撰写说明': 'Writing', '使用': 'Use', '运行': 'Run',
  '未安装': 'Not installed', '未登录': 'Not signed in', '已停用': 'Off', '已到上限': 'Limit reached', '未提供用量': 'No usage reported', '无法启动': 'Does not start', '未设置': 'Not set up',
  '有新版本': 'New version', '正在重启…': 'Restarting…', '连接已断开，正在重新连接…': 'Connection lost. Reconnecting…',
  // what is put into it
  '复制表格': 'Copy the table', '下载 CSV': 'Download CSV', '下载': 'Download', '打开': 'Open', '表格': 'Table', '复制全文': 'Copy this message', '原始大小': 'Full size', '上一张': 'Previous', '下一张': 'Next', '浏览器不允许复制': 'The browser does not allow copying', '无法读取这个文件': 'This file could not be read',
  // the conversation
  '给 {name} 发送需求、想法、图片或文件': 'Send {name} a request, an idea, pictures or files', '发送需求或想法': 'A request or an idea', '发送': 'Send', '添加附件': 'Attach files',
  '还没有对话。在下方输入需求、想法，或添加图片和文件。': 'No conversation yet. Type a request or an idea below, or add pictures and files.', '回到最新': 'Back to the latest', '正在读取更早的记录…': 'Loading earlier entries…',
  '撤下': 'Withdraw', '已撤下': 'Withdrawn', '撤下这条消息？还没有处理，撤下后不再处理。': 'Withdraw this message? It has not been read yet and will not be acted on.',
  '全部继续': 'Resume all', '已继续': 'Resumed', '暂停全部任务？正在运行的步骤会立即中断，进度保留，继续后接着做。': 'Pause all tasks? Steps that are running stop at once. Progress is kept and work continues when you resume.',
  '{name} 已停用，{who}暂停运行。可在“设置 · 订阅”中启用。': '{name} is off, so these are paused: {who}. Turn it on in Settings · Subscriptions.', '{name} 用量已用完，{time} 重新检查。': '{name} is used up. Next check {time}.', '{name} 已到你设置的上限（{window} {at}），{time} 重置后继续。': '{name} has reached the limit you set ({window} {at}). Continues after the reset {time}.',
  '收起': 'Show less', '开始': 'Start', '删除': 'Delete', '展开全文': 'Show all', '等待处理': 'Waiting to be read', '正在处理': 'Working', '停止': 'Stop', '已停止': 'Stopped', '任务改由 {name} 完成': '{name} does the work instead', '主 agent 改用 {name}': 'The main agent goes on with {name}',
  '没有可用于“{kind}”的订阅': 'No subscription available for: {kind}', '管理订阅': 'Manage subscriptions', '以后再做': 'For later', '已加入“以后再做”': 'Added to “For later”',
  // beside it
  '进展': 'Progress', '收起进展': 'Hide progress', '展开进展': 'Show progress', '进行中': 'In progress', '另有 {n} 个': '{n} more', '受阻': 'Blocked', '等待上线': 'Waiting to go live', '未开始': 'Not started', '最近完成': 'Recently done', '最近汇报': 'Latest report', '已定的决策': 'Decisions taken',
  // the pages of the project
  '预览': 'Preview', '指出位置': 'Point at something', '宽度': 'Width', '电脑': 'Computer', '手机': 'Phone', '刷新': 'Reload', '在新标签页打开': 'Open in a new tab', '还原': 'Restore', '放大': 'Enlarge', '正在启动…': 'Starting…', '启动': 'Start', '重试': 'Try again',
  '未检测到网页': 'No page has come up', '程序已退出': 'The program has ended', '未识别到启动命令': 'No start command found', '启动命令': 'Start command', '交给主 agent': 'Give it to the main agent', '预览无法启动，请修复': 'The preview does not start. Please fix it', '请登记预览的启动命令': 'Please register the start command of the preview',
  // decisions
  '搜索决策': 'Search decisions', '没有匹配的决策': 'No matching decisions', '暂无决策': 'No decisions yet', '显示更早的决策': 'Show earlier decisions',
  '另有 {n} 项待确认': '{n} more to confirm', '{time} 前未确认，按默认选项执行': 'The default applies if not confirmed by {time}', '把握：高': 'Confidence: high', '把握：中': 'Confidence: medium', '把握：低': 'Confidence: low',
  '不可撤销': 'Cannot be undone', '回答': 'Answer', '其他回答或补充说明': 'Another answer, or a comment', '确认': 'Confirm', '选择': 'Choose', '对比': 'Compare', '要求补充': 'Ask for more', '需要补充什么？': 'What is missing?', '退回补充': 'Send back',
  '请先填写回答': 'Write an answer first', '请写明需要补充什么': 'Say what is missing', '已确认': 'Confirmed', '已批准发布 {commit}': 'Release of {commit} approved',
  '已退回补充': 'Sent back', '超时，按默认执行': 'not answered in time, default applied', '已选择': 'chosen', '要求补充：': 'Asked for: ',
  '查看改动': 'View changes', 
  // settings: what has changed, and the tests
  '改动': 'Changes', '未上线': 'Not live yet', '已上线': 'Live', '暂无改动': 'No changes yet', '显示更早的改动': 'Show earlier changes', '返回决策卡': 'Back to the decision', '已删除': 'Deleted', '{n} 个提交': 'Commits: {n}',
  '受保护的文件，不显示内容': 'A protected file: its content is not shown', '二进制文件': 'A binary file', '仅移动位置': 'Moved only', '没有内容改动': 'No change in content', '另有 {n} 行未显示': 'Lines not shown: {n}',
  '测试': 'Tests', '全部测试': 'All tests', '通过': 'Passed', '未通过': 'Failed', '运行 {n} 次': 'Run {n} times', '选择运行': 'Choose a run', '暂无测试': 'No tests yet', '显示更早的测试': 'Show earlier tests',
  // settings: tasks, reports and context
  '停止“{title}”？它的下级任务和临时 agent 一起停止，已提交的改动保留。': 'Stop “{title}”? The tasks and one-off agents below it stop too. Committed changes are kept.', '停止“{title}”？': 'Stop “{title}”?', '删除这一条？': 'Delete this entry?', '显示更早的任务': 'Show earlier tasks',
  '汇报': 'Reports', '暂无汇报': 'No reports yet', '显示更早的汇报': 'Show earlier reports',
  '状态': 'Status', '正在读取…': 'Loading…', '暂无任务': 'No tasks', '未分配': 'Not assigned', '说明': 'Brief', '验收标准': 'Acceptance', '最近进展': 'Latest note', '更新时间': 'Updated', '临时 agent': 'One-off agents', '已完成': 'Done', '暂无记录': 'Nothing recorded',
  '上下文': 'Context', '全面压缩': 'Full compression', '全面整理': 'Full review', '文件': 'File', '暂无共享上下文': 'No shared context yet',
  '你的决策': 'Your decisions', '决策原文': 'Decisions, word for word', '待审核': 'To review', '未填写原因': 'No reason given', '审核记录': 'Reviewed', '修改上下文': 'Change the context', '例如：删除关于旧账号表的条目': 'For example: remove the entries on the old accounts table', '请输入修改内容': 'Say what to change', '已发送': 'Sent',
  // statistics
  '统计': 'Statistics', '近 {n} 天': 'Last {n} days', '成员': 'Members', '折算费用': 'Cost at API prices',
  '准确性': 'Accuracy', '退回补充的决策': 'Decisions sent back', '交叉审查发现必须修的问题': 'Cross reviews that found something to fix first', '交叉审查还没有完成，仍要批准？': 'The cross review is not finished yet. Approve anyway?', '立即唤醒': 'Woke at once', '合并唤醒': 'Woke together', '不唤醒': 'Did not wake', '拦截的无效消息': 'Blocked as useless',
  // subscriptions
  '在终端登录': 'Sign in from a terminal', '打开后输入 {word}': 'Then type {word} in it', '打开后按提示登录': 'It then asks you to sign in', '安装说明': 'How to install it', '在终端设置隔离，需要管理员确认': 'Set up its sandbox from a terminal, as an administrator', '复制': 'Copy', '已复制': 'Copied',
  '上限 {at}': 'Limit {at}', '用量上限': 'usage limit',
  '仅审查': 'Reviews only', '名称': 'Name', '用途': 'Use', '移除账号': 'Remove account',
  '调整 {name} 的顺序：第 {i} 位，共 {n} 位，按上下键移动': 'Move {name}: number {i} of {n}, use the up and down keys', '能力': 'Abilities', '编码': 'Code', '审查': 'Reviews', '调研': 'Research', '联网搜索': 'Web search', '生图': 'Pictures',
  '不支持：{kinds}': 'Not supported: {kinds}', '首次使用时识别：{kinds}': 'Found out on first use: {kinds}',
  '其他 CLI': 'Another CLI', '启动命令': 'Command', '启动命令，例如：npx -y amp-acp': 'Command, for example: npx -y amp-acp',
  // why a one-off agent runs where it does
  '{name} 仅用于审查': '{name} does reviews only', '{name} 未登录': '{name} is not signed in', '{name} 无法启动': '{name} does not start', '稍后自动重试。如果一直无法启动，请更新或重新安装这个工具。': 'It is tried again in a while. If it still does not start, update the tool or install it again.', '{name} 不支持{kind}': '{name} does not support {kind}', '{name} 已到上限': '{name} has reached its limit', '{name} 是否支持{kind}尚未确认': '{name} may not support {kind}', '{name} 与作者同属一家': '{name} is with the author’s vendor',
  '另有 {n} 个不可用': '{n} more not available', '指定的订阅': 'subscription asked for', '等待用量重置': 'waits for the reset',
  '添加账号': 'Add an account', '选择 CLI': 'Choose a CLI', '名称，可留空': 'Name, optional', '已添加': 'Added', '拖动排序': 'Drag to reorder', '实验性': 'experimental',
  '停用 {name}？{who}正在使用，停用后暂停运行，重新启用后继续。': 'Turn off {name}? These run on it and pause until it is on again: {who}.', '移除 {name}？登录信息仍保留在本机，但不再使用。': 'Remove {name}? Its sign-in stays on this computer but is no longer used.',
  // skills
  '{cli} 自带': 'Built into {cli}', '自带 skill': 'Built-in skills', '未使用 {n}': 'Not used: {n}', '厂商自带': 'From the vendor', '随账号提供': 'Comes with the account', '本机添加': 'Added on this computer',
  '已在“{where}”停用': 'Off in {where}', '使用你添加的同名 skill': 'Uses the one you added', '近 30 天运行 {n} 轮，使用 {m} 次': 'Last 30 days: {n} turns, used {m} times', '“{where}”近 30 天未使用': 'Not used in {where} for 30 days', 
  '近 30 天在“{where}”使用过 {n} 次，仍要停用 {name}？': '{name} was used {n} times in {where} in the last 30 days. Turn it off anyway?', '“{where}”的记录还不够，不能确定用不到 {name}，仍要停用？': 'There is not enough on record for {where} to be sure that {name} is not needed. Turn it off anyway?',
  '“{where}”已满 {n}/{n}': '{where} is full: {n}/{n}', '{n} 天未使用': 'Not used for {n} days', '不用它，结果一样': 'The same result without it', '不用它，结果更好': 'Better results without it',
  '用于': 'Used in', '对照一次': 'Compare', '对照中': 'Comparing', '对照已排队，额度空闲时运行': 'Comparison queued, runs on spare quota', '更好 {better} · 一样 {same} · 更差 {worse}': 'better {better} · same {same} · worse {worse}',
  '对照失败：{error}': 'Comparison failed: {error}', '未对照': 'Not compared', '适用的已完成任务': 'Finished tasks it is meant for', '{n} 次没有打开': 'not opened in {n}', '每个会话占 {n} token': '{n} tokens in every session', '停用后反而多占 {n} token': 'Takes {n} tokens more when off', '停用后不省上下文': 'Saves no context when off', '保留': 'Keep', '{n} 次': 'Used {n}×', '最近 {day}': 'Last {day}', '编辑': 'Edit', '启用': 'On', '无法在这里显示': 'Cannot be shown here',
  '拖入文件夹或 SKILL.md': 'Drop a folder or SKILL.md', '选择文件夹': 'Choose a folder', '选择文件': 'Choose a file', 'GitHub 链接': 'GitHub link', '检查': 'Check', '选择一个': 'Choose one', '本机已有': 'On this computer',
  '可运行的文件': 'Files that can run', '网络地址': 'Network addresses', '无': 'None', '隐藏字符': 'Hidden characters', '已有同名 skill（{where}），加入后替换': 'There is one of the same name ({where}). It is replaced', '换下': 'Replace', '加入': 'Add',
  '返回': 'Back', '{name} 已启用': '{name} is on', '{name} 已停用': '{name} is off', '{name} 已移到“{where}”': '{name} moved to {where}', '{name} 已移除': '{name} removed', '{name} 已保留': '{name} is kept', '{name} 已恢复': '{name} restored',
  '对照已排队：{n} 个已完成的任务，各做两遍': 'Comparison queued: {n} finished tasks, each done twice', '对照已取消': 'Comparison cancelled', '{name} 已加入“{where}”': '{name} added to {where}', '太大：最多 {n} 个文件、{m} MB': 'Too big: at most {n} files and {m} MB',
  // general
  '通用': 'General', '外观': 'Appearance', '跟随系统': 'System', '手机通知': 'Phone notifications', '发送测试通知': 'Send a test', '测试通知已发送': 'Test sent',
  '等待 {n} 个 agent 完成当前步骤': 'Waiting for the current step of agents: {n}', '更新并重启': 'Update and restart', '重启': 'Restart',
  '立即重启？正在运行的步骤会中断，重启后重新排队继续。': 'Restart now? Steps that are running are stopped and queued again.', '重启？不再开始新的步骤，等待正在运行的步骤完成后重启。': 'Restart? No new steps start; it restarts once the running ones are done.', '已开始重启': 'Restarting',
  // the team
  '默认（{what}）': 'Default ({what})', '困难任务使用 {model}': 'Hard work: {model}', '上线前': 'Before a release', '交叉审查': 'Cross review',
  '自动（{name}）': 'Automatic ({name})',   '主 agent': 'Main agent', '新成员': 'New member', '添加下级': 'Add a member below', '新增': 'new', '已修改': 'changed', '将被移除': 'Will be removed', '恢复': 'Restore', '团队模板': 'Team templates',
  '{n} 名成员有未应用的修改': 'Members with changes not applied: {n}', '预览影响': 'Preview the effects', '移除成员': 'Remove member', '更换订阅后开启新会话，并交接未完成的工作。': 'Changing the subscription starts a new session, with a handover of unfinished work.', '其他模型名称': 'Another model name', '上级': 'Reports to',
  '访问网络': 'Network access', '不允许': 'Off', '允许': 'On', '网页可能包含误导 agent 的指令。': 'Web pages can contain instructions that mislead an agent.', '同时运行的临时 agent': 'One-off agents at once', '职责': 'Duties', '例如：测试': 'For example: Testing', '简介': 'Summary', '每行一条': 'One per line', '分工': 'Role', '负责的文件': 'Files', '补充要求': 'More instructions',
  '头像 {n}': 'Portrait {n}', '重新生成': 'Generate again', '描述要生成的头像': 'Describe a portrait to generate', '正在生成…': 'Generating…', '生成': 'Generate', '上传图片': 'Upload a picture', '约需 10 秒，计入订阅用量': 'Takes about 10 seconds and counts towards a subscription', '头像已更新': 'Portrait updated', '请描述要生成的头像': 'Describe the portrait first', '生成失败，请重试': 'That did not work. Try again',
  '头像': 'Portrait', '照片': 'Photo', '卡通': 'Cartoon', '生成卡通头像': 'Generate a cartoon', '直接使用照片': 'Use the photo', '照片会发送给生成图片的服务商，计入订阅用量': 'The photo is sent to the vendor that generates the picture. Counts towards the subscription', '约需 1 分钟，可以离开此页': 'Takes about a minute. You can leave this page',
  '出错': 'Failed', '已中断': 'Interrupted', '系统': 'System', '立即运行': 'Run now', '运行原因，可留空': 'Reason, optional', '运行原因': 'Reason', '暂无运行记录': 'No runs yet', '暂无消息': 'No messages yet', '已加入队列': 'Queued', '请填写成员名称': 'Give every member a name',
  '放弃未应用的修改？': 'Discard the changes that are not applied?', '新增“{who}”，上级为“{boss}”。分配任务后才产生用量。': '{who} is added and reports to {boss}. Usage starts with the first task.', '沿用同名成员以前的记录，代码从新分支开始。': 'Earlier records under this name are used again; code starts on a new branch.',
  '“{who}”的上级由“{from}”改为“{to}”。': '{who} reports to {to} instead of {from}.', '{n} 个进行中的任务由新上级审阅。': 'Tasks in progress reviewed by the new superior: {n}.', '{n} 项待原上级处理的决策改由新上级处理。': 'Decisions that move to the new superior: {n}.', '{n} 个提交转到 main 上；原上级未发布的代码不会随之发布。': 'Commits moved onto main: {n}. Unreleased code of the former superior is not released with them.', '{n} 个提交转到新上级的分支上。': 'Commits moved onto the branch of the new superior: {n}.',
  '“{from}”更名为“{to}”。': '{from} is renamed to {to}.', '“{who}”从下次运行起使用新的运行设置。': '{who} uses the new run settings from the next run on.', '“{who}”可以访问网络。网页可能包含误导 agent 的指令。': '{who} can access the network. Web pages can contain instructions that mislead an agent.', '“{who}”不能再访问网络。': '{who} can no longer access the network.', '“{who}”的职责已修改，下次运行开启新会话。': 'The role of {who} has changed; the next run starts a new session.', '“{who}”的介绍已修改，不影响运行。': 'The summary of {who} has changed; the work is not affected.',
  '团队变为 {n} 层，每个任务的用量和耗时都会增加。': 'The team gets {n} levels. Every task uses more and takes longer.', '“{who}”有 {n} 名直接下级，建议不超过 6 名。': '{who} has {n} direct reports. No more than 6 are advised.', '最多 {n} 名成员同时运行，其余排队。': 'At most {n} members run at once; the others queue.',
  '正在运行的步骤会停止。': 'The running step is stopped.', '{n} 个临时 agent 会停止。': 'One-off agents stopped: {n}.', '未提交的改动先保存为一个提交。': 'Uncommitted changes are saved as a commit first.', '{n} 个未合并的提交保留在本地分支。': 'Unmerged commits kept on the local branch: {n}.', '撤回 {n} 项决策：{cards}': 'Decisions withdrawn ({n}): {cards}', '未完成的任务：{tasks}': 'Unfinished tasks: {tasks}',
  '不转交，任务取消，代码保留': 'Nobody: tasks are cancelled, code is kept', '移除“{who}”。已完成的工作和记录保留。': '{who} is removed. Finished work and records are kept.', '未完成的工作转交给': 'Unfinished work goes to', '接手的成员': 'Who takes over', '需要修改后才能应用': 'Not ready to apply', '返回修改': 'Back to editing', '应用': 'Apply', '已应用': 'Applied',
  // projects
  '项目': 'Projects',   '新建或导入': 'Add project', '当前': 'Current', '位置': 'Location', '需求': 'Goal', '来源': 'Source', 'Git 仓库': 'Git repository', '本机文件夹': 'Local folder', '新建': 'New', '项目名称': 'Project name', '暂无项目': 'No projects yet', '没有子文件夹': 'No folders in here', '继续': 'Continue',
  '新建文件夹': 'New folder', '文件夹名称': 'Name of the folder', '请输入文件夹名称': 'Enter a name for the folder', '创建': 'Create', '选择其他文件夹': 'Choose another folder', '换分支': 'Change the branch', '在 GitHub 打开 {repo}': 'Open {repo} on GitHub', '团队从这个分支开始工作，也上线到这个分支': 'The team starts from this branch and releases to it', '没有其他分支': 'No other branches',
  '等待 {n} 个 agent 完成当前步骤，然后换到 {branch}': 'Changing to {branch} when the running steps finish: {n}', '正在换到 {branch}': 'Changing to {branch}', '分支已从 {from} 换到 {to}': 'Branch changed from {from} to {to}', '没有换到 {to}：{why}': 'Not changed to {to}: {why}', '请输入仓库地址': 'Enter the address of the repository', '请选择文件夹': 'Choose a folder', '请输入项目名称': 'Enter a name', '近 90 天 {n} 次提交': 'commits in 90 days: {n}',
  '{n} 个文件未提交': 'uncommitted files: {n}', '{n} 个提交未推送': 'commits not pushed: {n}', '团队无法看到：{what}': 'The team cannot see: {what}', '目标': 'Goal', '例如：增加登录页，并适配手机': 'For example: add a sign-in page and make it work on phones', '不能出错的部分': 'What must not go wrong', '例如：付款、用户数据': 'For example: payments, user data',
  '速度': 'Pace', '节省用量': 'Save usage', '标准': 'Standard', '更快': 'Faster', '团队使用的语言': 'Language of the team',
  '正在分析…': 'Analysing…', '推荐团队': 'Suggest a team', '还没有能带团队的 CLI，请先登录或接入一个': 'No CLI that can lead a team is signed in yet. Sign in to one or connect one first', '用量已到上限，未生成推荐': 'The usage limit is reached, so no suggestion was made', '无法生成推荐，请检查 CLI 登录和网络': 'No suggestion could be made. Check the CLI sign-in and the network',
  '主 agent 使用的订阅': 'Subscription of the main agent', '推荐的团队': 'Suggested team', '未识别到具体文件，已写入团队规则': 'No files recognised. It is in the rules of the team',
  '权限': 'Permissions', '文件、命令和网络': 'Files, commands, network', '不限制': 'No limits', '只限本项目': 'This project only',
  '只运行指定的命令': 'Listed commands only',
  '可以改代码、运行任何命令、联网和提交，不使用项目外的文件。': 'Agents change code, run any command, go online and commit. They leave files outside the project alone. ',
  '可以改代码、运行任何命令、联网和提交，但打不开项目外的文件。': 'Agents can change code, run any command, go online and commit, but cannot open files outside the project.',
  '在 Windows 上，系统不会阻止命令打开项目外的文件，只靠规则约束。需要更严格时，选择“只运行指定的命令”。': 'On Windows nothing stops a command from opening them: it is a rule the agents are given. For more than that, choose “Listed commands only”.',
  '在 Linux 上，只有 Claude Code 能阻止命令打开项目外的文件，并且需要安装 bubblewrap 和 socat；其他工具只靠规则约束。': 'On Linux only Claude Code can stop a command from opening them, and only with bubblewrap and socat installed. For the other tools it is a rule they are given.',
  '只能读写项目文件、使用 Git，以及运行下面的命令。需要其他命令时会请你确认。': 'Only the files of the project, Git and the commands below. For any other command you are asked.',
  '可以使用这台电脑上你能使用的一切，包括密钥和已登录的账号。': 'Agents can use everything you can use on this computer, keys and signed-in accounts included.',
  '上线': 'Release', '需要我批准': 'After my approval', '自动上线': 'Automatic', '自动上线时，交叉审查没有必须修的问题就直接上线，否则仍由你决定。': 'When automatic, a release goes out once the cross review finds nothing that must be fixed. Otherwise it is still yours to decide.',
  '只能读取文件和使用 Git': 'Only reading files and Git', '例如：npm test': 'For example: npm test', '访问网络在“成员”中逐个设置。': 'Network access is set for each member under Members.', '已保存，从下次运行起生效': 'Saved. Counts from the next run on', '请输入命令': 'Enter a command',
  '允许在本机运行的命令': 'Commands that may run on this computer', '未识别到测试命令': 'No test commands recognised', '添加命令': 'Add commands', '每次确认后写入': 'After each confirmation, to',
  '正在创建…': 'Creating…', '创建项目': 'Create the project', '项目 {name} 已创建，正在读取项目结构': '{name} is created. Reading its structure',
});
if (LANG !== 'zh') translatePage(document.body);
