'use strict';
// The dashboard's language: the browser's, or the one picked on the settings page, remembered per device. The page is written in
// Chinese, and that text is the key: t('今天') gives it in the chosen language, with {names} filled in.
// A text without a translation stays as it is, so what the CEO or the agents wrote can pass through t() too.
// What is filled in is not escaped here. For one more language, add a table like EN and its name to LANGUAGES.
const LANGUAGES = { zh: '中文', en: 'English' };
const LANG = (() => {
  const browser = navigator.language?.startsWith('zh') ? 'zh' : 'en';
  try {
    const picked = localStorage.getItem('lang');
    if (Object.hasOwn(LANGUAGES, picked)) return picked;
    // a device from the time when the page was in Chinese unless told otherwise
    const first = localStorage.getItem('view') || localStorage.getItem('tab') ? 'zh' : browser;
    localStorage.setItem('lang', first);
    return first;
  } catch {
    return browser;
  }
})();
const LOCALE = { zh: 'zh-CN', en: 'en-US' }[LANG];
const COMMA_ZH = '、';
const COMMA = { zh: COMMA_ZH, en: ', ' }[LANG]; // between the items of a list

const EN = {
  // pages and navigation
  '页面': 'Pages', '项目': 'Project', '更多': 'More', '关闭': 'Close',
  '今天': 'Today', '待你决定': 'Decisions', '总监汇报': 'Director’s report', '任务': 'Tasks', '想法箱': 'Ideas', '组织': 'Team', '共同记忆': 'Shared memory', '设置': 'Settings',
  '决定': 'Decisions', '汇报': 'Report', '想法': 'Ideas', '记忆': 'Memory',
  // time
  '昨天': 'yesterday', '明天': 'tomorrow', '刚刚': 'just now', '{n} 分钟前': '{n} min ago', '{n} 小时前': '{n} h ago', '{n} 小时': '{n} hours', '{n} 天': '{n} days',
  // the system
  '还没有项目。先在终端运行：': 'No project yet. First run this in a terminal:',
  '旧版本 · 需在终端手动重启一次': 'Old version · restart it once in the terminal',
  'Coordinator 重启中…': 'Coordinator is restarting…',
  '平滑重启中：等 {n} 个运行做完这一轮…': 'Restarting gracefully: waiting for {n} running turn(s)…',
  '立即重启': 'Restart now', '平滑重启': 'Restart gracefully', '测试推送': 'Test push',
  '版本，启动于 {time}': 'Version, started {time}',
  '有新版本 · 平滑重启': 'New version · restart gracefully',
  '发一条测试推送到手机': 'Send a test notification to your phone',
  '已发送，看看手机': 'Sent, check your phone',
  '立即重启会中断正在运行的 Agent（它们会排队，重启后接着做）。确定？': 'Restarting now interrupts the agents at work (they queue up and go on afterwards). Continue?',
  '平滑重启：不再开新的运行，等正在跑的这一轮做完后，用磁盘上的新代码重启。确定？': 'Graceful restart: nothing new starts, and once the running turns are done it restarts with the new code on disk. Continue?',
  '正在重启': 'Restarting', '已开始平滑重启': 'Graceful restart started',
  '浅色': 'Light', '深色': 'Dark', '换成{theme}': 'Switch to {theme}',
  '恢复运行': 'Resume', '全部暂停': 'Pause all', '已全部暂停。': 'Everything is paused.',
  '暂停后会立刻中断所有正在运行的 Agent（状态保留，恢复后继续）。确定？': 'Pausing interrupts every agent at work (they keep their state and go on when you resume). Continue?',
  '平滑重启后可用': 'Available after a graceful restart',
  // agents
  '总监': 'Director', '档案员': 'Archivist',
  '工作中': 'Working', '等你决定': 'Waiting for you', '排队中': 'Queued', '空闲': 'Idle', '停用中': 'Switched off', '{time} 恢复': 'Back at {time}',
  '工作中 {n}/{all} · 今日 {runs} 轮': '{n}/{all} working · turns today: {runs}',
  '点一下就能看详情、改设置、换形象。': 'Click someone for details, settings and looks.',
  '平滑重启后显示简介和分工': 'What they do shows up after a graceful restart',
  '唯一直接向你汇报的人，带着主任们推进项目，自己不写代码。': 'The one who reports to you. Moves the project forward with the leads and writes no code.',
  '把想法变成任务': 'Turns ideas into tasks', '派活和协调': 'Hands out work and coordinates', '审阅成果': 'Reviews results', '整理要你决定的事': 'Prepares what you need to decide', '写汇报': 'Writes the report',
  '维护团队的共同记忆，不写代码，也不派活。': 'Keeps the team’s shared memory. Writes no code and hands out no work.',
  '审阅大家提交的经验': 'Reviews what the others submit', '合并重复、压缩篇幅': 'Merges duplicates and keeps it short', '把你的决定整理成规则': 'Turns your decisions into rules', '归档过时的内容': 'Archives what is out of date',
  '运行设置': 'Run settings', '模型': 'Model', '思考强度': 'Effort', '默认': 'Default', '自己填…': 'Type another…', '模型名': 'Model name', '默认模型': 'default model', '强度 {effort}': 'effort {effort}',
  '保存': 'Save', '取消': 'Cancel', '唤醒一次': 'Wake once',
  '保存后从下一轮运行开始生效（写回 {file}）。': 'Takes effect from the next turn (written to {file}).',
  '已保存，下一轮生效': 'Saved, takes effect next turn',
  '唤醒原因（会作为提示交给它）': 'Why wake it? (it gets this as its prompt)', 'CEO 手动唤醒：检查收件箱并汇报现状': 'Woken by the CEO: check your inbox and report where things stand',
  '已排队': 'Queued',
  '运行记录': 'Runs', '看过程': 'Show log', '还没运行过': 'No runs yet', '消息': 'Messages', '没有消息': 'No messages', '（无记录）': '(nothing logged)',
  '开销与准确性（近 7 天）': 'Cost and accuracy (last 7 days)',
  '轮数': 'Turns', '折算花费': 'Cost at API prices', '平均上下文': 'Average context', '最大上下文': 'Largest context', '新会话': 'New sessions', '还没有': 'none yet',
  '消息：马上唤醒 {urgent} · 合并唤醒 {normal} · 不唤醒 {info} · 拦下的无效消息 {refused}': 'Messages: woke at once {urgent} · woke together {normal} · did not wake {info} · refused as noise {refused}',
  '准确性：你打回的卡 {reworked}/{answered} · 交叉审查发现问题 {reviews_with_issues}/{reviews}': 'Accuracy: cards you sent back {reworked}/{answered} · reviews that found problems {reviews_with_issues}/{reviews}',
  // looks
  '换形象': 'Change look', '随机': 'Random', '现成的': 'Ready-made', 'AI 画': 'Drawn by AI', '自己的图片': 'Your picture', '形象 {n}': 'Look {n}',
  '想要什么样子': 'What should it look like', '想要什么样子？比如：戴圆眼镜的水獭，蓝色毛衣': 'What should it look like? For example: an otter with round glasses and a blue sweater',
  '正在画…': 'Drawing…', '再画一张': 'Draw another', '画一张': 'Draw', '约 10 秒，会用一点 Claude 额度': 'About 10 seconds, uses a little Claude quota',
  '选一张图片': 'Choose a picture', '喜欢的人物、宠物照片都可以。会裁成方形，只存在你自己的机器上。': 'A character you like, a photo of your pet, anything. It is cropped to a square and stays on your own machine.',
  '恢复默认': 'Back to default', '形象已换好': 'Look changed', '已恢复默认': 'Back to default', '写一句想要什么样子': 'Say what it should look like',
  '这张没画好，再试一次': 'That one did not work out, try again', '先画一张': 'Draw one first', '先选一张图片': 'Choose a picture first', '平滑重启后可以换形象': 'Looks can be changed after a graceful restart',
  '橘猫': 'Orange cat', '灰猫': 'Gray cat', '黑猫': 'Black cat', '白猫': 'White cat', '奶牛猫': 'Tuxedo cat', '三花': 'Calico', '暹罗': 'Siamese',
  '柴犬': 'Shiba', '金毛': 'Golden retriever', '哈士奇': 'Husky', '柯基': 'Corgi', '贵宾': 'Poodle', '拉布拉多': 'Labrador', '比格': 'Beagle', '斑点狗': 'Dalmatian',
  '白兔': 'White rabbit', '灰兔': 'Gray rabbit', '棕兔': 'Brown rabbit', '棕熊': 'Brown bear', '北极熊': 'Polar bear', '熊猫': 'Panda',
  '品种': 'Breed', '毛色': 'Coat', '发型': 'Hair', '侧分': 'Side part', '短发': 'Short', '刺猬头': 'Spiky', '波波头': 'Bob', '长发': 'Long', '马尾': 'Ponytail', '丸子头': 'Bun', '卷发': 'Curly', '光头': 'Bald',
  '发色': 'Hair colour', '肤色': 'Skin', '胡子': 'Beard', '没有': 'None', '有': 'Yes', '眼镜': 'Glasses', '黑框': 'Black', '红框': 'Red', '墨镜': 'Sunglasses',
  '配饰': 'Extra', '耳机': 'Headphones', '领带': 'Tie', '领结': 'Bow tie', '围巾': 'Scarf', '棒球帽': 'Cap', '毛线帽': 'Beanie', '皇冠': 'Crown', '衣服': 'Clothes', '背景': 'Background',
  // decisions
  '总监还没有发出汇报。': 'The director has not reported yet.',
  '最近已决定': 'Recently decided', '没有需要你决定的事。': 'Nothing needs your decision.', '暂无': 'Nothing yet', '部署': 'Deploy', '开放问题': 'Open question',
  '{time} 后按默认': 'default applies after {time}', '为什么给不出选项：': 'Why there are no options: ', '你的回答…': 'Your answer…', '提交': 'Submit',
  '把握：': 'Confidence: ', '高': 'high', '中': 'medium', '低': 'low', '推荐': 'Recommended', '不可逆': 'Irreversible',
  '其他 / 补充说明（可选）': 'Other / anything to add (optional)', '全部按推荐': 'As recommended', '打回补充': 'Ask for more', '还需要补充什么？': 'What is missing?', '打回': 'Send back',
  '写一句需要补充什么': 'Say what is missing', '先写回答或附上文件': 'Write an answer or attach a file first', '还没选': 'Nothing picked yet', '{id} 还没选': '{id}: nothing picked yet',
  '上传中…': 'Uploading…', '已提交': 'Submitted', '已记录，但：{error}': 'Recorded, but: {error}', '已批准部署 {commit}': 'Deploy of {commit} approved',
  '已答复': 'Answered', '超时按默认': 'Default applied', '已打回': 'Sent back', '已撤回': 'Withdrawn',
  // tasks
  '全部任务': 'All tasks', '正在做': 'In progress', '按状态筛选': 'Filter by status', '全部': 'all', '现在没有正在做的任务。': 'Nothing in progress right now.', '还没分配': 'Not assigned',
  '没有正在做的任务：{who}': 'Nothing in progress: {who}', 'done 和 cancelled 只列最近 2 天的': 'done and cancelled only list the last 2 days', '没有任务。': 'No tasks.', '没有 {status} 的任务。': 'No {status} tasks.',
  // ideas and files
  '还没有想法。': 'No ideas yet.', '已处理的想法': 'Handled ideas', '（任务 #{id}）': ' (task #{id})', '（{n}）': ' ({n})',
  '待处理': 'New', '已立项': 'Planned', '已并入': 'Merged', '待澄清': 'Needs an answer', '已回复': 'Replied', '已处理': 'Done', '去回答 #{id}': 'Answer #{id}', '标为已处理': 'Mark as done', '没有这条想法': 'There is no such idea',
  '总监还没处理这条。标为已处理后，他就不会再看了。确定？': 'The director has not dealt with this one yet and will not look at it any more once it is marked as done. Continue?', '建议不做': 'Advised against', '你在做': 'With you',
  '随手写一句，可以附文件、照片、截图（拖进来或粘贴）…': 'Jot it down. Files, photos and screenshots can go along (drop or paste)…',
  '投递': 'Send', '已投递，总监会处理': 'Sent, the director will take care of it',
  '添加附件：文本、Markdown、PDF、照片': 'Attach text, Markdown, PDF or photos', '添加附件：文本、Markdown、PDF、照片（也可以粘贴或拖进卡片）': 'Attach text, Markdown, PDF or photos (or paste, or drop them on the card)',
  '附件': 'Attach', '移除': 'Remove', '截图': 'screenshot', '无法读取这张图片': 'This picture cannot be read', '一次最多 8 个附件': 'At most 8 files at a time',
  '不支持 {name}：只支持文本、Markdown、PDF 和图片': '{name} is not supported: only text, Markdown, PDF and pictures', '{name}：{error}（可以先转成 JPG 再发）': '{name}: {error} (converting it to JPG may help)',
  // shared memory
  '要看哪个文件': 'File to show', '主题：': 'Topic: ', '核心': 'Core', 'CEO 的决定': 'The CEO’s decisions', 'CEO 决定原文': 'The CEO’s decisions, word for word', '存档': 'Archive',
  '还没有共同记忆。': 'No shared memory yet.', '这个版本的 Coordinator 还没有共同记忆（平滑重启后就有）。': 'This version of the coordinator has no shared memory yet (a graceful restart brings it).',
  '版本': 'Version', '占用': 'Used', '约 {n} / {all} token': 'about {n} of {all} tokens',
  '档案员把预算加了 {n}%：': 'the archivist raised the budget by {n}%: ', '档案员把预算减了 {n}%：': 'the archivist lowered the budget by {n}%: ',
  '上次全局压缩 {day}': 'last full compression {day}', '上次全局整理 {day}': 'last full review {day}', '，{n} 道考题都答得上来': ', all {n} quiz questions answered',
  '待审提交': 'Waiting for review', '最近审阅': 'Recently reviewed', '没有待审的提交': 'Nothing is waiting for review', '还没有审阅记录': 'Nothing reviewed yet', '已采纳': 'Accepted', '未采纳': 'Not taken',
  '给档案员的指示，比如：删掉「踩过的坑」里关于 X 的那条': 'Tell the archivist what to change, for example: remove the entry about X', '发给档案员': 'Send to the archivist', '已发给档案员': 'Sent to the archivist',
  // quota
  '{time} 重置': 'resets {time}', '暂无数据': 'no data yet', '{name} 额度用完，{time} 再探测。': '{name} is out of quota, next check at {time}.',
  '{name} 的 {n} 天额度已到 {at}，不再开新的运行，剩下的留给你用。{time} 重置。': '{name} has used {at} of its {n}-day quota: nothing new starts, the rest is yours. Resets {time}.',
  '{name} 的 5 小时额度已到 {at}，剩下的留给你用。{time} 重置。': '{name} has used {at} of its 5-hour quota: the rest is yours. Resets {time}.',
  '{name} 停用中，{who}都停着。在“设置”里可以打开。': '{name} is switched off, so these are resting: {who}. Switch it on in Settings.',
  // settings
  '看板': 'Dashboard', '语言': 'Language', '只换这台设备上看板的文字。团队写的内容（汇报、任务、决策卡）目前还是中文。': 'Changes the dashboard’s own text, on this device. What the team writes (reports, tasks, decision cards) is still in Chinese.',
  '订阅': 'Subscriptions', '每个订阅给团队用多少，由你定。改了马上生效，正在跑的那一轮会先做完。': 'You decide how much of each subscription the team may use. Changes apply at once; turns that are running finish first.',
  '正常使用': 'On', '只做审查': 'Reviews only', '停用': 'Off', '怎么用': 'Use',
  '正在查看连接情况…': 'Checking the connection…', '查不到连接情况': 'Connection unknown', '已登录': 'Signed in', '{plan} 套餐': '{plan} plan',
  '还没装 {name}': '{name} is not installed', '还没登录，在终端运行：': 'Not signed in. Run this in a terminal:',
  '{who}在用': 'Used by {who}', '接一次性的小活': 'Takes one-off jobs', '做上线前的审查': 'reviews deploys', '备用：同一家排在前面的账号停用了才用它': 'Spare: used when the vendor’s accounts above it are off', '还没有人用它。在“组织”里点开一个人，把订阅换成它': 'Nobody runs on it yet. Open someone in Team and pick this subscription', '只在上线前审查代码，不接别的活': 'Only reviews code before a deploy', '停用中，什么都不会派给它': 'Switched off, nothing goes to it',
  '停用中，{who}都停着，等你重新打开': 'Switched off. Resting until you switch it on: {who}',
  '最多用到 {at}': 'use up to {at}', '不留，全部用完': 'use all of it', '{n} 小时额度': '{n}-hour quota', '{n} 天额度': '{n}-day quota',
  '已用 {used}': '{used} used', '留 {rest} 给你自己': '{rest} kept for you', '已到上限，重置后再用': 'limit reached, goes on after the reset', '还没有用量数据，用过一次就有': 'no numbers yet, they come with the first use',
  '还没登录。在终端运行这一行，在打开的网页里登录这个账号：': 'Not signed in. Run this line in a terminal, then sign in to this account on the page that opens:',
  '改名': 'Rename', '名字': 'Name', '厂商': 'Vendor', '添加': 'Add', '再接一个账号': 'Connect another account', '比如：公司的账号': 'For example: work account',
  '同一家可以接好几个账号，各用各的登录和额度。名字只存在这台电脑上。': 'You can connect several accounts of one vendor, each with its own sign-in and quota. The name stays on this computer.',
  '已添加，再登录一次就能用': 'Added. Sign in once and it is ready', '移除这个账号': 'Remove this account', '已移除': 'Removed',
  '移除 {name}？它的登录信息还留在这台电脑上，但不会再用到。': 'Remove {name}? Its sign-in stays on this computer but is not used any more.',
  '换到另一个订阅会开一个新会话，靠交接记录接着做。': ' Moving to another subscription starts a new session, which goes on from the handoff note.',
  '停用 {name}？{who}都在用它，会停下来等，直到你重新打开。': 'Switch off {name}? These run on it and will rest until you switch it back on: {who}.',
  '已保存': 'Saved',
  // changing the organisation
  '调整组织': 'Change the team', '已经离开的人': 'People who have left', '归{boss}管': 'reports to {boss}',
  '点一个人就能改；点加号，在他下面加人。最后一步之前，什么都不会变。': 'Select a person to change them, or the plus to add somebody below them. Nothing changes until the last step.',
  '新来的': 'new', '改过': 'changed', '把你的话变成任务，向你汇报': 'Turns what you say into tasks and reports to you', '管共同记忆，服务所有人': 'Keeps the shared memory, for everybody',
  '在{who}下面加一个人': 'Add somebody below {who}', '不撤了': 'Keep', '要撤掉的': 'Leaving', '换成现成的团队': 'Start from a ready-made team', '用这个': 'Use this',
  '改了 {n} 个人': '{n} changed', '还没有改动': 'No changes yet', '放弃': 'Discard', '退出': 'Close', '看看会发生什么': 'See what happens', '放弃这些改动？': 'Discard these changes?',
  '加一个人': 'Add a person', '职位': 'Title', '比如：测试主任': 'For example: Test Lead', '代号': 'Short name', '归谁管': 'Reports to',
  '代号会用在分支名里，保存以后不能再改：小写英文字母开头，只用字母、数字和短横线。': 'The short name is part of the branch names and cannot be changed once saved. It starts with a lowercase letter; letters, digits and hyphens only.',
  '一句话介绍': 'In one sentence', '职责，一行一条': 'Duties, one per line', '负责哪些文件，一行一条': 'Files they look after, one per line', '比如 src/web/**。不填就按上面的职责来。': 'For example src/web/**. Left empty, the duties above count.',
  '特别要交代他的话': 'Anything they should know', '上网查资料': 'May look things up online', '同时最多用几个 Worker': 'Workers at the same time', '加进来': 'Add', '改好了': 'Done', '撤掉这个人': 'Let them go',
  '不可以': 'No', '可以': 'Yes', '不用 Worker': 'none', '先写职位': 'Write a title first', '代号 {name} 已经有人用了': 'The short name {name} is taken',
  '{who}加入，归{boss}管。派给他活才开始花额度。': '{who} joins and reports to {boss}. It costs nothing until there is work for them.',
  '这个代号以前有人用过：他的笔记本还在，会接着用；代码从新的分支开始。': 'This short name was in use before: its notebook is still there and goes on; the code starts from a new branch.',
  '{who}改归{to}管（原来归{from}）。': '{who} now reports to {to} (was: {from}).', '手上的 {n} 个任务跟着他走，由新上级审阅。': 'Their open tasks ({n}) go along; the new superior reviews them.',
  '{n} 张等原上级答复的卡，改由新上级答复。': 'Cards waiting for the former superior ({n}) go to the new one.',
  '他自己的 {n} 个提交会接到 main 上；原上级还没上线的代码不会跟着他上线。': 'Their own commits ({n}) move onto main; the former superior’s code that is not live yet stays behind.',
  '他自己的 {n} 个提交会接到新上级的分支上。': 'Their own commits ({n}) move onto the new superior’s branch.',
  '{from}改叫{to}。': '{from} is now called {to}.', '{who}下一轮起用新的运行设置。': '{who} runs on the new settings from the next turn.',
  '{who}可以上网查资料了。网页里可能藏着骗人的指令，只开给真的需要的人。': '{who} may look things up online. Web pages can hide instructions meant to trick an agent, so allow it only where it is needed.', '{who}不能再上网查资料。': '{who} may no longer look things up online.',
  '{who}的职责改了：下一轮开一个新会话，按新的来。': '{who} has a new job description and starts a new session with it next turn.', '{who}在看板上的介绍改了，他的工作不变。': 'What the dashboard says about {who} changes; the work stays the same.',
  '团队变成 {n} 层。多一层，每个任务大约多花 $3 到 $7，慢 10 分钟左右；一个人记得住的项目，两层就够。': 'The team gets {n} levels. Each further level costs about $3 to $7 and 10 minutes more per task; two are enough for a project one person can keep in mind.',
  '{who}直接管 {n} 个人，会顾不过来。最好不超过 6 个。': '{who} has {n} direct reports, more than one can look after. Six at most is better.', '同时最多 {n} 个人工作，其他人排队等。': 'At most {n} work at the same time, the others wait in line.',
  '他正在跑的这一轮会停下。': 'The turn they are in stops.', '他的 {n} 个 Worker 会停下。': 'Their workers ({n}) stop.', '没提交的改动会先存成一个提交。': 'What is not committed yet is saved as a commit first.', '{n} 个还没合并的提交留在本地分支上。': 'Commits not merged yet ({n}) stay on a local branch.',
  '他提的 {n} 张决策卡会撤回：{cards}': 'Their open decision cards ({n}) are withdrawn: {cards}', '没做完的任务：{tasks}': 'Unfinished tasks: {tasks}', '笔记本和记录都留着，以后用同一个代号可以请回来。': 'The notebook and all records stay. The same short name brings them back.',
  '{who}离开。': '{who} leaves.', '没做完的事交给谁': 'Who takes over what is unfinished', '请选择': 'Choose', '不用接：任务作罢，代码留着': 'Nobody: drop the tasks, keep the code',
  '还不能保存': 'Not yet', '会发生什么': 'What will happen', '确认以后马上生效，不用重启。其他人手上的事不受影响。': 'It takes effect at once, without a restart. What the others are doing goes on.', '就这样改': 'Make the change', '再改改': 'Go back', '正在改…': 'Working…', '组织已经调整好': 'The team has been changed',
};
// what the coordinator itself answers when something cannot be done
const EN_SERVER = {
  '组织刚刚在别处改过，请重新打开再改': 'The team has just been changed somewhere else. Open this again and redo it', '先选好离开的人没做完的事交给谁': 'Choose who takes over from the people who leave',
  '至少要留一个干活的人：总监自己不写代码': 'Keep at least one person who does the work: the director writes no code', '每个人都要有职位名称': 'Everybody needs a title', '每个人都要有代号': 'Everybody needs a short name',
  '代号 {name} 不能用：要以小写英文字母开头，只用小写字母、数字和短横线，最多 24 个': 'The short name {name} does not work: it starts with a lowercase letter and has lowercase letters, digits and hyphens only, 24 at most',
  '有两个人都叫 {name}：名字不能重复': 'Two people are called {name}', '{name} 是系统保留的名字，请换一个': '{name} is a reserved name, please choose another', '{name} 的上级写成了自己': '{name} reports to itself', '{name} 的上级 {boss} 不存在': '{name} reports to {boss}, who is not there',
  '{name} 的上级绕成了一圈（{way}），到不了总监': 'The superiors of {name} go round in a circle ({way}) and never reach the director', '{name} 在第 {n} 层：最多 {max} 层，总监算第 1 层': '{name} is on level {n}: {max} at most, the director being the first',
  '{name} 负责的 {files} 不在上级 {boss} 的范围里': '{name} looks after {files}, which {boss} above does not', '有一段文字超过了 {n} 个字': 'One of the texts has more than {n} characters', '一栏最多写 60 行': '60 lines at most in one field', '最多 40 个人': '40 people at most',
  '当前是用 node src/main.ts 直接启动的，没有守护进程可以把它拉起来。请用 npm start 启动。': 'It was started directly with node src/main.ts, so nothing would bring it back up. Start it with npm start.',
  '想法不能为空': 'Write something first', '指示不能为空': 'Write something first', '这个项目还没有档案员': 'This project has no archivist yet', '没有这张待你决定的卡': 'There is no such open card', '这张卡已经被处理过了': 'This card has already been handled',
  '描述最多 {n} 个字': 'At most {n} characters', '现在没有能画画的模型': 'No model can draw right now', 'Claude 额度不够了，或者在设置里停用了': 'Claude is out of quota, or switched off in Settings',
  '上一张还没画完，稍等一下': 'The last one is still being drawn, one moment', '没画成': 'It did not work out', '没画成：{error}': 'It did not work out: {error}',
  '名字最多 {n} 个字': 'A name can have at most {n} characters', '已经有一个订阅叫 {name} 了': 'There is already a subscription called {name}', '没有这个订阅': 'There is no such subscription',
  '{who} 还在用 {name}，先在“组织”里给他们换一个订阅': 'These still run on {name}: {who}. Give them another subscription in Team first', '{name} 现在只做审查，先在设置里改成正常使用': '{name} is kept for reviews. Switch it on in Settings first',
  '额度上限要在 10% 到 100% 之间': 'The limit has to be between 10% and 100%', '{who} 在用 {name}，它不能只做审查': '{name} cannot be for reviews only: {who} run on it',
  '{name} 目前只能当 Worker 和审查员，不能担任 {who}': '{name} can only be a worker or a reviewer for now, not {who}', '{name} 不支持思考强度 {effort}': '{name} has no effort level {effort}', '模型名不合法': 'That is not a valid model name',
};

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all);
const t = (text, values = {}) => fill((LANG === 'en' && Object.hasOwn(EN, text) && EN[text]) || text, values);
// `word` translates the names of people in it
function serverText(text, word = t) {
  if (LANG !== 'en' || !text) return text;
  for (const [zh, en] of Object.entries(EN_SERVER)) {
    const m = new RegExp(`^${zh.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, '(?<$1>[\\s\\S]+)')}$`).exec(text);
    if (!m) continue;
    const { who, ...rest } = m.groups ?? {};
    return fill(en, who ? { ...rest, who: who.split(COMMA_ZH).map((x) => word(x)).join(COMMA) } : rest);
  }
  return t(text);
}

// the texts that stand in index.html
function translatePage(root) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const text = walk.currentNode.data.trim();
    if (text) walk.currentNode.data = walk.currentNode.data.replace(text, () => t(text));
  }
  for (const name of ['title', 'placeholder', 'aria-label'])
    for (const el of root.querySelectorAll(`[${name}]`)) el.setAttribute(name, t(el.getAttribute(name)));
}
document.documentElement.lang = LOCALE;
if (LANG !== 'zh') translatePage(document.body);
