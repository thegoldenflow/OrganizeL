# 成人 ADHD 启动研究工具包

配套文档见 [ADHD-Coach-Design.md](https://github.com/thegoldenflow/OrganizeL/blob/829232198bdd55df74b784aa89a5bc563dff3d7b/docs/adhd-coach/ADHD-Coach-Design.md)。所有输入都是合成案例。这里提供协议原型与核查工具，没有可分发的桌面产品、参与者数据或训练完毕的模型。请勿用于诊疗或直接招募。

## 1　复跑最小闭环

从仓库根目录执行 `cd research/adhd-coach`，然后在该目录运行下列命令。测试环境为 Python 3.12.16、Node 24.24.0。依赖版本见 requirements.txt，建议隔离环境。

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest -v test_core
python demo.py
python simulate.py
```

Windows 可用 .venv\Scripts\python.exe 代替 python。合成实验脚本会覆写 results 中对应文件。快速检查可用 `python simulate.py --reps 100 --out quick.csv`。仿真默认每场景 3,000 次、10 对任务。参数、随机种子与合成结果生成方法都在 simulate.py 中。

- ledger.sql 与 core.py 实现最小 SQLite 计划、分配与事件表，重复分配幂等、显式求助绕过自动预算、按事件顺序判定启动，以及只供离线评估的保守策略。窗口完整性标记与有效编辑事件由上游提供。示例未实现传感器、真实鉴权、撤回删除、跨进程投递保证、策略训练或人类研究安全控制。
- test_core.py 与 results/test.txt 是 10 个契约测试。demo.py 写出 100 个合成人物、各 10 对任务的完整样例与风险差。示例刻意给两个终点注入相反方向的作用，只检验数据流。不能用来证明研究假设。
- results/power.csv 的 reject_H0 在真值为零时表示假阳性比例，否则为检出概率。coverage 是 95% 区间覆盖率。MCSE 是拒绝率的蒙特卡洛标准误。base 和 loss 设观测独立，mnar 专为演示偏差，不能作样本量依据。
- verify.R 是**未执行**的合成数据交叉校验模板。需要 R ≥4.2 及 MRTAnalysis 0.4.1。安装该版本后运行 `Rscript verify.R`。它比较 EMEE 的风险比和直接比值，不检验 Python 的风险差标准误。仅用于本例完整、平衡、等概率数据。真实数据的缺失需另作统计处理。

## 2　复核上游项目

脚本需要本地可信仓库。先在空目录分别取得源代码并核对提交。source-lock.json 固定了仓库、提交、所列关键文件的 LF 规范化 SHA-256。仅检查清单内的文件。源码探针在当前进程中加载这些模块，建议在隔离开发环境运行。工具包未打包第三方项目。

```bash
git clone https://github.com/JunLang-7/focusloop.git upstream0
git -C upstream0 checkout --detach 23b246590a3e86274ee9f9b8259b85726dc83082
python checks/verify_source.py JunLang-7/focusloop upstream0
git clone https://github.com/MIACollaborative/pJITAI-toolbox.git upstream1
git -C upstream1 checkout --detach 8dc5e763b43f2cf04af440d6da81dd2f1a79239d
python checks/verify_source.py MIACollaborative/pJITAI-toolbox upstream1
git clone https://github.com/tqian/MRTAnalysis_R-package.git upstream2
git -C upstream2 checkout --detach 7eeda52101e75c3de11035dac9043e1e6d7adfff
python checks/verify_source.py tqian/MRTAnalysis_R-package upstream2
git clone https://github.com/lumia-zhu/MetaPlan.git upstream3
git -C upstream3 checkout --detach 56ef4161667853e5da44e381318320c19e53b300
python checks/verify_source.py lumia-zhu/MetaPlan upstream3
node checks/focus.mjs upstream0
python checks/pjitai.py upstream1
node checks/metaplan.mjs upstream3
```

FocusLoop 仅替换内部模块路径，Node 擦除 TypeScript 类型。pJITAI 仅替换应用层依赖并改名测试夹具的两个键，保留算法文件原样。MetaPlan 仅测关键词分类和候选合并，使用公开英文版。结果见 results 中同名 JSON。没有启动桌面端、Flask、远端 API 或连接真实数据库。MRTAnalysis 的 R 源码和测试做静态检查，运行需另外配置 R。

上游版本条款以各固定提交的 LICENSE、文件头和第三方依赖通知为准。本包源码探针只针对记录版本，不对后续版本作同样假设。
