# OrganizeL · V1 功能清单

核对日期 2026-12-25　|　[V1 主线 main · e844b8b1](https://github.com/thegoldenflow/OrganizeL/tree/e844b8b1b1262104b6289109ca77802c014eabfe)

67 项中有 47 项为 V1 独有，20 项在 V2 也有对应功能。合并后保留规划、任务、成果和账号管理。

原版的草稿、路线及助手主要用本地规则，模型连接与试聊另有实现。采用消息不会替用户发送。

V1 主线的 45 项 Node 测试通过，覆盖行为记录、状态升级和完成清单等。未联调 PostgreSQL 或外部模型。

本清单按用户操作、决策逻辑、研究工具和数据能力划分。有交集表示两版解决相近问题，操作和口径可能不同，多个按钮可合为一项。数量用于核对范围，不代表产品得分。「独有」表示在对方本次核对的快照中未发现同类流程。验收列为建议，尚未整合。检查原型行为不等于验证真人效果。

## 模块索引

| 编号 | 模块 | 本版条目 | 对方也有 | 本版独有 |
|---|---|---:|---:|---:|
| A | 方向与规划 | 11 | 0 | 11 |
| B | 收集与管理事项 | 9 | 2 | 7 |
| C | 开始与执行 | 10 | 4 | 6 |
| D | 卡住时的帮助 | 11 | 5 | 6 |
| E | 预约与提醒 | 3 | 2 | 1 |
| F | 草稿、助手与模型 | 5 | 0 | 5 |
| G | 真实启动与反馈 | 1 | 1 | 0 |
| J | 进展与行动回顾 | 7 | 1 | 6 |
| L | 账号、存储与离线 | 6 | 3 | 3 |
| M | 导览与界面 | 4 | 2 | 2 |

各项编号与对照表一致，保留跨版本的编号间隔。「优先核对」表示容易丢失入口、误读数据或影响权限的功能。

## A　方向与规划

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| A01 **近期方向与示例** | 新用户可从例子改写近期方向，先预览路线再决定是否启用。 [NowPage.tsx L71](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L71) | V1 独有 | 保留方向入口，也允许直接开始临时任务。 |
| A02 **暂存一个新方向** | 可替换、丢弃或以后再拆。当前方向和路线保持不变。 [PlanPage.tsx L98](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L98) | V1 独有 | 暂存后刷新，原计划和暂存内容均可找回。 |
| A03 **按方向拟路线** | 按方向类别匹配本地模板，展示阶段、每阶段成果和行动。 [mockAI.ts L564](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/mockAI.ts#L564) | V1 独有 | 标明模板建议，用户确认后才写入。 |
| A04 **更换方向与回退** | 换方向时预览新路线，未完成事项转入稍后，旧成果保留，可撤销。 [PlanPage.tsx L274](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L274) | V1 独有 | 改方向后找得到旧任务，撤销恢复原路线和约定。 |
| A05 **阶段路径与推进** | 标出已完成、当前和未来阶段，完成本阶段后进入下一阶段。 [PlanPage.tsx L402](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L402) | V1 独有 | 结束一次五分钟陪跑不会自动推进阶段。 |
| A06 **整条路线进度** | 汇总跨阶段完成量，切换阶段后仍能看到已有进展。 [PlanPage.tsx L340](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L340) | V1 独有 | 只按任务完成计算，分母不随陪跑轮次增长。 |
| A07 **说明为何优先** | 展示当前任务与主线、阶段和预计投入的关系。 [PlanPage.tsx L368](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L368) | V1 独有 | 区分「为什么做这件」和「为什么这样提示」。 |
| A08 **阶段内连续加任务** | 可在未结束的阶段直接添加多件事，无需经过待整理。 [PlanPage.tsx L491](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L491) | V1 独有 | 新任务留在所选阶段，撤销仅移除本次新增。 |
| A09 **调整顺序与焦点** | 支持提前、推后和设为当前行动，首页随之变化。 [PlanPage.tsx L657](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L657) | V1 独有 | 切换任务前保存正在写的内容，并结束旧提示计时。 |
| A10 **检查方向的时机** | 求职路径可按投递进度和外部反馈提示何时再检查方向。 [PlanPage.tsx L730](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L730) | V1 独有 | 求职专用条件只出现在适用路径。 |
| A11 **维持安排与休息** | 将生活事务、休息规则与阶段任务分开，稍后事项可重新加入规划。 [PlanPage.tsx L760](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/PlanPage.tsx#L760) | V1 独有 | 维持事项可以单独启动，休息规则不变成待办。 |

## B　收集与管理事项

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| B02 **待整理随手记** | 只写一句即可收集，无需先选分类或日期。 [InboxPage.tsx L66](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/InboxPage.tsx#L66) | V1 独有 | 在手机上随手记，不必自动进入陪跑。 |
| B03 **期限识别与修改** | 识别明天、周五、具体日期等期限，详情可修改或删除。 [dates.ts L102](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/dates.ts#L102) | V1 独有 | 保留截止日期，不把它变成预约启动时间。 |
| B04 **整理建议与理由** | 在待整理中批量生成去处建议，可查看理由、改选或逐条处理。 [InboxPage.tsx L109](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/InboxPage.tsx#L109) | V1 独有 | 保留人工改选，规则生成的建议有清晰标识。 |
| B05 **批量放好与撤销** | 可一次采用所有已生成的去处建议并撤销。 [InboxPage.tsx L48](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/InboxPage.tsx#L48) | V1 独有 | 批量处理前后任务数一致，可恢复原位置。 |
| B06 **改名、移动与归档** | 可改标题、移动分组、归档并恢复，详情展示任务信息。 [Drawer.tsx L448](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Drawer.tsx#L448) | V1 独有 | 以任务编号关联历史，改名不丢过往轮次。 |
| B07 **全部事项检索** | 跨待整理、规划、维持、稍后、归档搜索，按位置及完成状态筛选。 [AllTasksPage.tsx L64](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/AllTasksPage.tsx#L64) | V1 独有 | 同一任务在各入口的状态一致。 |
| B08 **稍后处理** | 「稍后考虑」承接暂缓任务，之后可加入规划。 [InboxPage.tsx L273](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/InboxPage.tsx#L273) | 两版有交集 · 优先核对 | 同一任务保留一个编号。暂缓、移出队列和删除历史分别处理。 |
| B09 **任务分类** | 规划分为求职、学习、个人项目、生活、其他。 [types.ts L1](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/data/types.ts#L1) | 两版有交集 · 优先核对 | 同时保留规划分类与训练分类。例如个人项目下可以有编程和写作。 |
| B10 **首页期限与生活提示** | 当前行动之外另列有期限事项及维持安排。 [NowPage.tsx L1697](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1697) | V1 独有 | 次要信息可收起，快捷启动仍然可见。 |

## C　开始与执行

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| C01 **单任务首页** | 展示当前行动、阶段、第一步、完成标准及预计时间。 [NowPage.tsx L685](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L685) | 两版有交集 | 一个首页兼容「继续当前行动」和「直接开始」。 |
| C02 **按任务选择主操作** | 写消息、改简历或判断时给出代拟入口，其他任务直接从第一步开始。 [NowPage.tsx L942](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L942) | V1 独有 | 用户可切换为自己做，代拟和自主启动分别记录。 |
| C03 **按需拆解步骤** | 非当前事项可以暂不拆，成为当前行动或手动要求时再生成步骤。 [reducer.ts L476](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/state/reducer.ts#L476) | V1 独有 | 刚加入阶段的非当前任务保持未拆，手动拆解可回退。 |
| C04 **编辑步骤清单** | 可改名、增删、调序、重新拆解，最多八步，保留确认与撤销。 [Drawer.tsx L865](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Drawer.tsx#L865) | V1 独有 | 步骤修改后已完成部分仍然正确，临时提示不覆盖用户清单。 |
| C05 **两分钟起步动作** | 「拆得更细」会在原有步骤前增加一个容易动手的动作。 [mockAI.ts L355](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/mockAI.ts#L355) | V1 独有 | 保留原清单，允许撤回新增的起步动作。 |
| C06 **勾选、确认与附文** | 勾选或取消步骤，单独确认任务完成，可附上自己写的内容。 [NowPage.tsx L1815](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1815) | V1 独有 | 点击「结束本轮」不会自动勾掉步骤。 |
| C07 **专注视图与正计时** | 简洁视图仅留当前步骤，可打开正计时，页面隐藏时暂停计时。 [FocusOverlay.tsx L45](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/FocusOverlay.tsx#L45) | V1 独有 | 计时关闭也能使用简洁视图，后台时长不加入校准。 |
| C09 **本轮随手写** | 自己做时可选填文本并随完成结果保存。 [NowPage.tsx L1871](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1871) | 两版有交集 | 允许不完成就存草稿，明确哪些内容只在本机。 |
| C10 **按类别提供开头** | 根据标题和类别给出可编辑的任务步骤。 [mockAI.ts L212](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/mockAI.ts#L212) | 两版有交集 | 离线时仍能给出可用动作，勿覆盖已写内容。 |
| C16 **续做与恢复** | 可恢复草稿内容和上次光标位置，回到原来那一段。 [NowPage.tsx L1034](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1034) | 两版有交集 · 优先核对 | 恢复草稿、步骤和续做提示，防止重复计算一次全新启动。 |

## D　卡住时的帮助

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| D01 **太大了** | 把一步缩小到核对少量信息，允许改内容并记录小步推进。 [NowPage.tsx L1259](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1259) | 两版有交集 | 先给最小动作，需要时再展开核对表。 |
| D02 **不知道怎么开始** | 提供可修改的开头，保存第一段就记为推进。 [NowPage.tsx L1403](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1403) | 两版有交集 | 允许「先打开材料」和「给我开头」两种路径。 |
| D03 **分心了** | 切到简洁视图，临时想法放进待整理，退出时反馈返回次数。 [FocusOverlay.tsx L57](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/FocusOverlay.tsx#L57) | 两版有交集 | 记下念头后焦点回原任务，不能误算成正文启动。 |
| D04 **怕做不好** | 可选出脑中的想法，改成可行动的说法，再试五分钟。 [NowPage.tsx L1459](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1459) | 两版有交集 | 保留私稿选项和可跳过的想法改写。 |
| D05 **无聊、提不起劲** | 有独立入口，可改写想法，先尝试十分钟。 [NowPage.tsx L1096](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1096) | V1 独有 | 合并原因列表时保留十分钟选项，区别于五分钟观察窗。 |
| D06 **没力气或没睡好** | 自动切换低精力，首页只要求推进最小一步。 [NowPage.tsx L1105](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1105) | 两版有交集 | 保留休息、短尝试与低精力三种选择，休息时不再催促。 |
| D08 **手动切换精力** | 可主动切换精力状态，调整首页的今天最低目标。 [Layout.tsx L370](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Layout.tsx#L370) | V1 独有 | 精力、启动难度分别记录，用户无需先求助。 |
| D09 **预计用时校准** | 同类已完成、开启计时且有实际分钟数的任务至少五件后，显示用时中位数。 [calibrate.ts L16](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/calibrate.ts#L16) | V1 独有 | 四件不显示，五件显示。不用等待提示的时间替代专注用时。 |
| D10 **完成后难度反馈** | 完成后可选刚好、有点吃力、还有余力，并得到后续建议。 [NowPage.tsx L1629](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1629) | V1 独有 | 与提示量反馈分开，不能将「吃力」解释成「提示过多」。 |
| D11 **休息边界与收工** | 到达休息边界可结束今天或继续，收工时总结推进并给出明日起点。 [NowPage.tsx L390](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L390) | V1 独有 | 选择收工后不再自动启动下一轮。 |
| D12 **断档后的恢复** | 间隔三天以上回来时提示看待整理、选一件、尝试十五分钟，可收起。 [NowPage.tsx L1544](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1544) | V1 独有 | 恢复建议不等于新一轮已开始。 |

## E　预约与提醒

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| E01 **预约、改约、取消** | 当前行动可选建议时间或自选时间，首页到点提示，可改约或取消。 [NowPage.tsx L1170](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/NowPage.tsx#L1170) | 两版有交集 · 优先核对 | 同时约两件，切换首页焦点不应擅自取消另一件。 |
| E02 **避开休息时间** | 从维持安排读取休息日和不再工作时间，检查预约冲突。 [plan.ts L77](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/plan.ts#L77) | V1 独有 | 多任务预约沿用休息规则，冲突先提示。 |
| E03 **日历文件** | 导出含任务及接续动作的 .ics，改约时提醒处理旧日历项。 [plan.ts L210](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/plan.ts#L210) | 两版有交集 | 同一预约只生成一个日历事件，说明导出后不会自动同步改约。 |

## F　草稿、助手与模型

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| F01 **规则助手与快捷操作** | 可输入继续、卡住、整理、约时间、查进展等意图，其他内容可记入待整理。 [AssistantPanel.tsx L44](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/AssistantPanel.tsx#L44) | V1 独有 | 保留可用的本地规则，区分规则回复与真实模型调用。 |
| F02 **简历、消息与判断草稿** | 可生成模拟简历改写、消息草稿和判断建议，业务内容使用本地规则。 [mockAI.ts L32](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/mockAI.ts#L32) | V1 独有 | 清楚标注生成来源，不能把模板展示成已调用模型。 |
| F03 **草稿编辑、复制与对比** | 可编辑并自动保存、复制、查看原文差异，提示改写中新出现的数字。 [Drawer.tsx L269](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Drawer.tsx#L269) | V1 独有 | 保留差异视图，采用前能核对新增数字。 |
| F04 **按用途采用草稿** | 成果可记完成，步骤建议只写入清单，采用消息只算写好，不会代发。 [Drawer.tsx L191](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Drawer.tsx#L191) | V1 独有 · 优先核对 | 采用消息和实际发出分开。AI 生成也不算用户独立动笔。 |
| F05 **多模型连接管理** | 管理多个提供商和密钥，启停、测试、列出及选择模型，支持试聊。普通账号共用，演示账号受限。 [README.md L93](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/README.md#L93) | V1 独有 | 复用连接层，单独处理每个用户对发送任务内容的同意。 |

## G　真实启动与反馈

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| G01 **接触任务与动手证据** | 首次点「卡住了」也可能记为开始接触，不能推断已经动手。 [activityRules.ts L202](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/state/activityRules.ts#L202) | 两版有交集 · 优先核对 | 仅点「卡住了」时允许记接触和求助，实际启动保持未知。 |

## J　进展与行动回顾

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| J01 **七天回顾** | 最近七天统计行动、小步、成果、外部结果，并显示累计推进。 [ProgressPage.tsx L96](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/ProgressPage.tsx#L96) | 两版有交集 · 优先核对 | 并列展示任务完成数和启动轮次，明确两者的统计日边界。 |
| J02 **时间线和筛选** | 按时间查看行动、小步、成果、外部结果和调整，支持分类筛选。 [ProgressPage.tsx L135](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/ProgressPage.tsx#L135) | V1 独有 | 同一任务的多轮陪跑可展开，不重复计为任务完成。 |
| J03 **成果库** | 可回看草稿和已采用成果，打开后继续查看或复制。 [ProgressPage.tsx L230](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/ProgressPage.tsx#L230) | V1 独有 | 正式成果与陪跑随手写分开，未确认的文字不自动发布。 |
| J04 **外部回应跟踪** | 可记录等待反馈的事项，收到回复后标为积极、一般或未通过，附说明。 [ProgressPage.tsx L260](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/ProgressPage.tsx#L260) | V1 独有 | 任务完成不自动产生外部好消息。 |
| J05 **做到了与周期事项** | 汇总已完成任务、每次周期完成、阶段和积极结果。阶段及好消息不另计任务件数。 [done.ts L50](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/state/done.ts#L50) | V1 独有 | 周期事项可反复完成，累计件数不被陪跑轮次放大。 |
| J06 **计划外补记** | 可补记今天或昨天完成的事，支持删除、撤销和匹配已有任务。 [DonePage.tsx L84](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/DonePage.tsx#L84) | V1 独有 | 命中未完成事项时先请用户确认，避免重复记两件。 |
| J07 **按日查看已完成事项** | 按天分组并筛选计划内或计划外，展示今天、近七天与累计件数。 [DonePage.tsx L200](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/pages/DonePage.tsx#L200) | V1 独有 | 保留原版凌晨五点的任务换日规则，迁移不静默修改日期。 |

## L　账号、存储与离线

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| L01 **账号登录和邀请注册** | 用户名密码、邀请码、持久登录和退出，账号各自存储。 [README.md L36](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/README.md#L36) | V1 独有 | 新用户可从空白状态开始，切换账号看不到另一人的轮次。 |
| L02 **演示账号和示例场景** | 演示账号可重置并切换普通、低精力和中断恢复场景。 [Layout.tsx L209](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Layout.tsx#L209) | V1 独有 | 排除演示账号和模拟历史，防止参与个人或群体训练。 |
| L03 **账号管理工具** | 命令行可管理邀请、列出用户、重置密码和改名。 [README.md L44](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/README.md#L44) | V1 独有 | 管理员操作不改变任务与模型归属。 |
| L05 **数据保存与恢复访问** | 服务可用时按账号写回数据库，断网时保留浏览器副本，重连后尝试补存。 [sync.ts L100](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/sync.ts#L100) | 两版有交集 · 优先核对 | 尊重原有本地范围，不经同意不把旧草稿、模型或实验记录传到服务端。 |
| L06 **多窗口写入保护** | 按版本号提交，冲突时采用服务端新版本并提示，未保存的本次修改可能丢失。 [sync.ts L69](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/sync.ts#L69) | 两版有交集 | 同一轮不能由两个窗口重复训练，冲突应明确提示。 |
| L07 **行为流水和撤销** | 按事件记录操作、时间和时区，撤销追加记录，和当前状态快照分开。 [activity.ts L1](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/activity.ts#L1) | 两版有交集 | 只用可验证的轮次重建模型，原有操作日志保留审计用途。 |

## M　导览与界面

| 编号与功能 | 已有行为与来源 | 对照 | 合并后建议验收 |
|---|---|---|---|
| M01 **首次引导与重放** | 新手提示和分步聚焦导览，可退出和重播，不代替用户点击。 [tour.ts L1](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/lib/tour.ts#L1) | V1 独有 | 导览不产生用户启动标签，演练不写入正式历史。 |
| M02 **主题切换** | 绿色、蓝色和深色可切换，同设备保留配色。 [Layout.tsx L142](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Layout.tsx#L142) | V1 独有 | 新陪跑页面在三种主题下都能辨认提示、状态和按钮。 |
| M03 **移动端导航** | 手机底部导航，抽屉支持下拉关闭，返回优先收起上层界面。 [Layout.tsx L463](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/src/components/Layout.tsx#L463) | 两版有交集 | 日常入口保持简洁，可从回顾或设置找到实验。 |
| M04 **键盘与焦点保护** | 弹层支持键盘退出、焦点限制和关闭后恢复。 [README.md L138](https://github.com/thegoldenflow/OrganizeL/blob/e844b8b1b1262104b6289109ca77802c014eabfe/README.md#L138) | 两版有交集 | 中文选字与提示同时出现时不丢字、不抢焦点。 |

## 如何使用这份清单

- 核对时以功能编号关联两个版本。一个任务可以有多轮尝试，保留任务编号、轮次编号和必要的时间顺序。
- 先验收能否从空白首页直接开始、求助、暂停、恢复和完成，再接入自动学习。
- 区分五分钟内动手、提示前启动、下次独立启动和任务完成。旧记录没有证据时保持未知。
- 研究、备份和群体摘要有不同的数据范围。实验导出不应带日常草稿，个人数据默认不参与群体训练。
