# 实验版数据字典

主机实时保存 `study/data/formal/<sessionId>.json`；自测保存到 `study/data/test/`。旧版数据仍可从 `study/data/` 根目录读取。每个 JSON 是一场会话的完整记录，含匿名 `participant`、唯一 `id`（Session ID）、`assignment`（三轮的 `mode` 与 `taskId`）、`demoVersion`、`materials.version`、UTC ISO 8601 时间、`status`、`events`、`rounds`、`comparison` 和 `questionnaire`。本地文件中的 `token` 用于恢复与提交鉴权，导出的 JSON 会去除它。

问卷提交成功后，系统额外在项目相对目录 `./results/formal/<participant>-<sessionId>/` 写入 `metrics.csv`、`questionnaire.csv`、`events.json`；自测使用 `./results/test/`。这是每场会话独立的可分析副本，原始会话文件仍在 `study/data/`。场后主持人判分会重新生成该场 `metrics.csv` 和 `events.json`。

## 时间与事件

- `startedAt` / `finishedAt`：会话开始与最终完成或退出的主机 UTC 时间。未完成会话的 `finishedAt` 为空。
- `rounds[i].startedAt` / `completedAt`：轮次开始的浏览器 UTC 时间与结束的主机 UTC 时间。浏览器时间可能存在设备时钟偏差。
- `rounds[i].durationMs`：从本轮页面启动到结束的浏览器单调时钟毫秒数，包含阅读、停顿和网络等待；不是纯操作时间。
- `events[].id`：唯一事件 ID；同一事件重传时服务端去重。
- `events[].at`：主机收到并保存事件的 UTC 时间；`clientAt` 是浏览器产生事件的 UTC 时间；`elapsedMs` 是相对本轮开始的浏览器单调时钟毫秒数。跨设备比较以 `elapsedMs` 为主。
- `events[].round`、`type`、`target`、`value`、`before`、`after`：轮次、行为类别、对象 ID、简短值及修改前后状态。`before/after` 对无法可靠捕获的操作为 `null`，不编造。
- `rounds[i].checkpoint`：最近一次已上传的中间状态（时间、步骤、模块、连线、位置）；`materials` 是初始状态，`rounds[i]` 是最终状态。中途断网时，浏览器待上传事件暂存在该浏览器，并在恢复网络后重试；主机只拥有已确认保存的部分。
- `page_hidden` / `page_visible`：页面失焦及返回；`idleGapsOver30s` 由相邻已记录事件间隔推算，不能等同于用户完全无操作。
- 本固定模板不调用模型。AI 调用、接受率与响应时延均为 `NA`；没有撤销/重做功能，故相关次数也是 `NA`。`activeOperationMs` 和 `systemWaitMs` 无可靠测量，标为 `NA`。

## 指标 CSV

`study-results.csv` 每位正式参与者每轮一行，使用 `participant + sessionId + round` 关联。`mode` 是条件 A/B/C，`taskId` 是任务 1/2/3，`round` 是执行顺序。`sessionStatus` 区分 active、questionnaire、completed、withdrawn；未完成轮次的用时和最终内容可能为空。

- `firstActionMs`：首次研究相关事件的 `elapsedMs`。`firstAnyEditMs` 是首次编辑开始或增删/采用方案的时间，可能只是未提交的编辑尝试。`firstCommittedModificationMs` 是首次已记录生效的步骤编辑、增删或方案采用时间。
- `firstStepOpenMs` / `firstTargetViewMs`：首次打开任一步骤/预设错误步骤的时间。打开不等于发现问题。
- `firstErrorTargetEditMs` / `firstCorrectItemEditMs`：首次开始修改预设错误/正确步骤的时间；`firstErrorTargetCommittedMs` 是预设错误步骤首次生效修改的时间。修改不等于修正正确。
- `editedStepCount`：产生 `step_edit_start` 的不同步骤数。`editEvents` / `modificationCount`：步骤编辑、步骤/连线增删和方案采用事件数。文本界面的 `step_edit` 在输入框提交 change 时记录，连续敲字不逐键计数。
- `interactionCount`：除轮次启动、页面失焦/返回以外的已记录事件数。`edgeChanges`、`nodeMoves`、`moduleOpens`、`impactViews`、`optionApplies`、`warningViews`、`warningProceeds`、`pageHiddenCount` 是相应事件数。
- `maxInteractionGapMs` / `idleGapsOver30s`：相邻记录事件的最大间隔、至少 30 秒的间隔数；不能准确区分思考、阅读与离开。
- `finalErrorStep` / `finalCorrectStep`：结束时预设目标步骤的文字。`manualF`、`manualR`、`manualM`、`valid`、`manualNote` 由主持人依据 PDF 判分，不自动推断。
- `detectionRank` / `impactRank` / `preference`：三种界面的排序和首选界面。`questionnaireSubmittedAt` 是主机确认问卷的时间。

`study-questionnaire.csv` 每场正式会话一行，含题目原始答案。跳过题为留空；完整 JSON 中跳过题为 `null`。第 5 题的多选答案在 CSV 中用 ` | ` 分隔。问卷没有 Likert 或反向计分题，不产生这两类派生分数。

## 不自动计算的评价

任务成功率、修改正确率、影响范围识别准确率和最终方案质量需要主持人依据最终计划与原话评价。系统保留原始操作和方案结果，不生成未经验证的分数。预设方案是固定文案，不计为实时 AI 生成或调用。
