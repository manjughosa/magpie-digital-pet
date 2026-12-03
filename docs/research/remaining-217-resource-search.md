# 剩余 217 条的成套动作素材调查

## 本轮结论

咲耶兽 X 已完成接入，当前为 **433 + 66 + 151 = 650**。本轮没有再增加物种，没有为 217 条批量生图，也没有将单张画或不完整动作包当作完整替换。

剩余 217 条中，没有在本轮调查里验证到能直接批量接入、画风合适且覆盖插件照顾动作的完整资源包。建议先保留现状，不启动大规模补画。已确认两条值得留存的资源线索：

1. **Digimon UP：覆盖 28 条基础点阵记录，已有精细彩色动作，但只有四类动画，暂不直接替换。**
2. **Digimon World Championship：原帖说明每只 40 组 GIF，动作种类很合适；公开压缩包这次未能下载，尚不能统计目标覆盖数或确认可直接接入。**

逐条结果见 [remaining-217-candidates.csv](remaining-217-candidates.csv)，桌面同内容文件为 `雀内一号_剩余217条.csv`。其中 28 条标记为不完整候选，其余 189 条未验证到可直接替换的完整包；后者不等于互联网上不存在素材。

## 1. 已使用来源及其分支

[sundeth/omnipet](https://github.com/sundeth/omnipet) 当前精细集已按物种英文名、日文罗马名与规范化 X Antibody 名称匹配过，66 个 X 代图和 151 条基础点阵均无对应独立精细包。

另外取得三个公开分支的完整文件树，检查 `monsters_hidef` 中 ZIP 和已解包的 `0.png` 路径：

- [NikiSuckau/omnimon](https://github.com/NikiSuckau/omnimon)
- [Pepperoni-Secret/omnimon](https://github.com/Pepperoni-Secret/omnimon)
- [justintechnerd/omnimon](https://github.com/justintechnerd/omnimon)

对剩余 217 个目标没有新增独立精细素材命中。没有仅凭分支文件数量较多就认定有可补物种。

## 2. Digimon UP：28 条有部分资源

来源：[dannyphang/digimon-up-sprites](https://github.com/dannyphang/digimon-up-sprites)，本轮 `main` SHA 为 `4eaee71cc949953e45ce5a77564469ba93e36907`。

读取了完整的 `baked` 一级目录（280 个文件夹）和 251 条物种资料，以文件夹名、英文名、引擎日文罗马名匹配；得到 28 条基础点阵目标，X 代图目标为 0。没有将活动换皮重复计为新的目标物种。

仓库说明和实取目录均显示四类成品动画：`idle`、`walking`、`attack`、`faint`。图像帧数很多，不等于覆盖了吃饭、睡觉、拒绝、训练、生病等动作。

实际下载并打开的样本：

| 物种 | 待机 | 行走 | 攻击 | 败北 | 文件合计 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gomamon 哥玛兽 | 16 | 9 | 16 | 20 | 61 |
| Candlemon 蜡烛兽 | 19 | 17 | 16 | 13 | 65 |

从两只的四类动画各取一帧，已打开对照图。细节、配色明显比当前基础点阵丰富；但攻击帧有较大的特效画布，需要统一身体大小、落点和特效显示范围。不能逐帧独立裁边缩放后直接当作一个稳定动画。

主要缺口是 **进食、睡觉等照顾动作没有对应成品动画**。如果要接入，需要继续找到这些姿势，或另行补画/改变动作表现。本轮不做这种扩展，也不拿站姿、败北图冒充缺失动作。

桌面样本：`数码宝贝素材对比/07_备用动作库样本.png`。该图仅按可见区域放大以便看画风，不代表最终适配结果。图片属于原游戏权利方；这里只保存调查预览，没有加入运行时素材。

## 3. World Championship：动作种类最接近要求，包尚未取得

来源：[Digimon World Championship Sprites 原帖](https://withthewill.net/threads/digimon-world-championship-sprites.15871/)。帖主 k23time 公开分享的包：

https://app.box.com/s/6o8zo53melb4d5g3n01feco4d8f7usb3

原帖说明每只（蛋除外）有 40 组 GIF，很多 GIF 含多个动画帧，动作编号包括：

- `0/1` 站立睁眼/闭眼，`2/3` 行走/跑步。
- `5/6` 受击/跳跃，`7..10` 四类攻击。
- `13/15` 两类睡觉，`14` 吃饭。
- `28/29/30` 开心/生气/欢呼，`32` 训练，`37` 倒下。

从说明看，它比 UP 四类动画更适合现有养宠动作体系，值得作为后续优先核对的来源。但本轮公开 Box 页面取回失败，公开直链下载超时，Imgur 示例也未成功取回；镜像搜索没有找到已验证的替代下载。因此 **未取得压缩包、未检查包内目录和实际图像，不能承诺覆盖多少条，也不能将其算作已解决**。本轮没有证据表明链接已经永久失效。

若以后能正常取得公开包，首先核对 151 条基础点阵目标的覆盖、画风、透明度、每个动作真实帧数和原点；不假定它会覆盖稀有 X 抗体形态。

## 4. 画师整表与图库

[DragonRod 的旧精灵数据库](https://www.deviantart.com/dragonrod342/art/DragonRod-s-Digimon-Sprite-Database-698049391) 明确区分静态精灵和带 sheet 图标的整套动作表。作者对自己的素材允许编辑和制作整表，要求署名所有参与画师。不能把列表中有某个物种等同于该物种已有完整动作。

旧数据库确实列出了目标物种的整表链接，例如：

- [Leviamon Sprite Sheet](https://www.deviantart.com/dragonrod342/art/Leviamon-Sprite-Sheet-779286445)
- [Duftmon Sprite Sheet](https://www.deviantart.com/dragonrod342/art/Duftmon-Sprite-Sheet-807647521)

但这次页面与图片元数据获取未成功，没有得到实际整表，不能统计动作数量、确认照顾姿势齐全或计入可直接接入。新站 [dragonrod-art.com](https://www.dragonrod-art.com/) 的物种分类页有大量静态展示，同样不能据此判定成套素材齐备。

另外找到 [ava-tobiax 的 MetalGreymon X Sprite Sheet](https://www.deviantart.com/ava-tobiax/art/MetalGreymon-X-Sprite-Sheet-293300061)。作者在页面明确要求使用前先获得其许可；本轮没有对外联系，也没有接入。这是具体候选的使用条件，不是对全部同人素材的统一判断。

## 5. 其他已筛查来源

- [Tortoiseshel Full Color Digimon Dot Sprites](https://withthewill.net/threads/full-color-digimon-dot-sprites.25843/)：原帖明确是给 16×16 LCD 点阵上色；画风不符合此次精细彩色要求，排除。
- [kaisadilla/digimon-sprite-collection](https://github.com/kaisadilla/digimon-sprite-collection)：检查实际资源目录，只有 Agumon、Airdramon、Angemon、Betamon、Togemon 五种图像资产，剩余 217 目标无命中；不是能覆盖大量目标的完整库。
- Spriters Resource 的 DS / DSi 游戏资源页能提供部分图表；World Championship 资源页指向了上述完整 GIF 包。部分单项下载页返回 403，没有据此推定已取得完整成套素材。没有从游戏文件自行提取或引入新运行时依赖。

## 后续决策

**当前停止批量补画，保留 217 条现状。** 有条件再次取得 World Championship 公开包时可优先核对；UP 的 28 条保存为备用线索，不当作已经补齐。若未来某个单独整表能够直接取得、动作齐全且画风通过，可逐套接入，不需要把 217 套都立项重画。

本轮新增接入仅咲耶兽 X：16 张源文件、15 个动作编号（源包只有 6 个不同姿势，其余编号复用），已测试、重载并从真实服务验证。当前图鉴 650 条全部有 PNG，579 个目录、9086 张 PNG；未提交、推送或发布。
