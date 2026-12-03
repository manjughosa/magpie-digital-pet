# 雀内一号：现有 650 条素材的完整上游盘点

## 决策结论

- 151 条基础点阵记录：当前上游没有匹配到同物种的独立精细版，不能直接从此来源升级。
- 咲耶兽 X（Sakuyamon X，`6-127`）已接入上游独立精细素材；仍有 66 条 X 形态记录代用普通版。
- 两类未解决问题没有重叠，共 217 条。当前组成是 **433 条已有精细彩色素材 + 66 条 X 代图 + 151 条基础点阵 = 650 条**。
- Moonmon、Sunmon 两条无 PNG 问题已通过本地制作解决，见 [雀内二号记录](internal-phase-two.md)。

前轮先完成二号制作与接入，再盘点一号；本轮完成咲耶兽 X 接入，然后调查剩余 217 条的外部成套动作资源。外部调查结论见 [remaining-217-resource-search.md](remaining-217-resource-search.md)。

## 本机当前构成

以下是互不重叠的来源/映射分类，不把目录数当作物种数：

| 分类 | 图鉴条目数 | 结论 |
| --- | ---: | --- |
| 使用上游精细集，未发现本次检查的 X 版代图问题 | 431 | 包含已修正的咲耶兽 X |
| X 形态代用普通版图片 | 66 | 当前上游无匹配的同风格精细包 |
| 使用基础点阵集 | 151 | 上游无匹配的精细包；含 `0-001` 的蛋记录 |
| 本地新制作 Moonmon、Sunmon | 2 | 已接入独立精细彩色动作图 |
| **合计** | **650** | 全部已有 PNG；579 目录、9086 张 PNG |

对应来源总数为 497 条使用上游 `monsters_hidef`、151 条使用 `monsters`、2 条本地制作。497 中包含 66 条使用普通版精细图的 X 形态，不能把来源属于精细集等同于形态正确。

## 代图问题的完整历史统计：67 条，已修 1 条，剩余 66 条

前轮只从“不同图鉴共用一个目录”的组里统计出了 60 条 X 版代图。这次逐条检查全部 650 条的物种身份和映射，发现还有 7 条虽然独占目录，却指向普通版的目录：

| 节点 ID | X 形态 | 当前代用目录 | 上游独立精细图 |
| --- | --- | --- | --- |
| `4-086` | Nefertimon X | `Nefertimon` | 未匹配到 |
| `4-097` | Pegasusmon X | `Pegasusmon` | 未匹配到 |
| `4-109` | Seasarmon X | `Seasarmon` | 未匹配到 |
| `5-084` | Mephistomon X | `Mephistomon` | 未匹配到 |
| `5-103` | OmniShoutmon X | `OmniShoutmon` | 未匹配到 |
| `6-027` | BlackWarGreymon X | `BlackWarGreymon` | 未匹配到 |
| `6-127` | Sakuyamon X | 原为 `Sakuyamon`，现为 `Sakuyamon (X Antibody)` | **已接入** |

“没有与其他图鉴共用目录”不等于“图片身份正确”。后续一号验收必须逐条对物种和外观，不能只按共享目录寻找问题。

## 已完成：咲耶兽 X 接入

源包：`assets/monsters_hidef/Sakuyamon (X Antibody)_dmc.zip`。

- Git blob SHA-1：`5d63b70e7117561a63f9e9c9638419a78958915e`，下载后已校验。
- 包内 `0.png` 至 `15.png` 齐全；`0..14` 可解码且均为 54×48。
- 已打开待机图，与本机当前普通版作并排对比，外观确实不同，属于同源精细彩色风格。
- 已新增 `sprites/Sakuyamon (X Antibody)/` 的 16 张原始 PNG，并修正该形态映射；普通版目录未改。上游 `0..14` 内有 6 个不同姿势，其余编号沿用上游重复帧，不宣称 15 个不同姿势。
- 已完成 10 个测试文件和 selftest 26/26，插件 off/on 重载后实际 `/api/state` 返回新目录，全部 16 张 HTTP 响应逐字节与本地相同。出战伙伴 ID 未因验收改变。

桌面预览：`数码宝贝素材对比/06_咲耶兽X_可升级对比.png`。

## 盘点方法与来源

当前 [sundeth/omnipet](https://github.com/sundeth/omnipet) `main` 的完整树 SHA：`782b2aea5274159326efe38c3962dcae6b3c2aec`，API 返回未截断；精细集 698 包、基础集 1084 包。

按本机引擎 `DIGIMON_DATA` 的 650 条记录和服务端相同的 sprite-map 查找顺序，读取当前映射，再用物种英文名、日文罗马名、当前目录名与源库包名进行匹配。匹配时统一大小写、标点、空格及 `X` / `(X Antibody)` 写法，身份匹配与当前目录来源分别检查。

151 条基础记录在英文名、日文罗马名和目录名匹配下均无独立精细集候选；最初 67 条代图 X 形态中只有 Sakuyamon X 匹配到精细集候选，现已接入，余下 66 条均只有基础集候选。

没有按分辨率推定来源。例如 Betamon、Lopmon、ToyAgumon、BanchoMamemon 的当前待机帧也是 48×48，但源库存在对应 `monsters_hidef` 包，不计入这 151 条基础集记录。来源匹配结论限定于上述完整源树与名称资料；不推断其他素材网站的情况，也没有逐一下载验证全部已有精细包的每张动作图。

完整逐条结果见 [internal-phase-one-inventory.csv](internal-phase-one-inventory.csv)，共 650 行，已标记 Sakuyamon X 完成。剩余 217 条及外部候选结果见 [remaining-217-candidates.csv](remaining-217-candidates.csv)；桌面对应文件为 `雀内一号_剩余217条.csv`。原桌面待处理清单保留了 218 条历史记录，其中咲耶兽 X 已标为完成。

未执行 git commit、git push 或发布。
