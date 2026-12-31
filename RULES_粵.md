# FiveLink 規則清單（你教我嘅全部規則 — 自我審核用）
_2026-07-26 · 每條規則後面括住 app 目前嘅做法，方便你逐條對_

## A. 基本概念
1. **TMS 碼 = LN（線路碼）+ RC（路線碼）**，係司機設定行車路線用。
2. **IBIS 碼**係乘客顯示屏 + 自動報站用。
3. 兩者意義唔同：IBIS 報到乘客落車嗰個站就夠；TMS 可以set到超過乘客目的地（例如入 siding）。
   → _App：左邊 LN/RC、右邊 IBIS 並排顯示。_
4. **一個旅程（A 去 B）= 一個 IBIS 碼**，無論中途經過咩、有冇調頭。
5. **一組 LN+RC = 單一方向一段**，唔可以包含調頭；有調頭就要兩組（或以上）。
6. TMS 輸入後 **sync 到車身處嘅站**，系統自動設定餘下路線 —— 所以只要**目的地啱 + 過城方式啱**，唔喺起點都用得。
7. 除非目的地改變，**盡量沿用預設嗰組碼**；唔經市中心嘅段，**LN 不變、只改 RC**。

## B. IBIS 碼結構
8. IBIS 碼嘅**百位數 = 一條服務線**；`x00` 嗰個碼 = 該線全程總站（例：`10xx` = ALT→BRY，`1011` = ALT→SPS 短程）。
9. **IBIS 2 = Not In Service**（不載客）。用於：
   - 中途站落晒客之後繼續行（例：ALT 去 BRK，用 1000 或 1002，到 BRK 按 2）
   - VIC→QRD 入廠段（中途仲有 QNS 一個站）
   - 站內移動（例：VIC(CT)→VIC(MG)）
10. **EAS = Early Airport Services**，只出現喺 Airport↔Rochdale 四組（72/73/77/78xx）。同一旅程有普通碼 + EAS 碼時，普通碼係預設。
    → _App：普通碼標 DEFAULT。_
11. 機場線只行到 VIC；去 Bury/Rochdale 乘客要喺 VIC 轉車，嗰啲碼係特殊情況先用。

## C. 過城（市中心）
12. 市中心邊界 = **DCF、VIC、PIC**。三條路：
    - **1CC**：DCF > SPS > MKT > SHL > VIC
    - **2CC**：DCF > SPS > EXS > VIC
    - **1CC 支線**：DCF > SPS > PCG > PIC（Ashton 線、平日 8pm 後 Altrincham 延長線、MediaCity–Etihad）
12a. **三條過城路各自雙向，每個方向係一條獨立路線**（即共六條有方向嘅路，例：DCF>SPS>MKT>SHL>VIC 同 VIC>SHL>MKT>SPS>DCF 係兩條路）。**所有路線都有方向** —— app 每次查詢由 from→to 推導方向，所有「後面／借碼／chain」判斷都以該方向為準。
13. `*1` = 1CC，`*2` = 2CC。**支線冇 2CC 對應**（唔使顯示「No 2CC」提示）。
14. 同一對站可以行 1CC 或 2CC（服務受阻用）—— **兩組碼都要顯示**，日常正常行車先用 1CC/支線（例外：EDD↔SHC、EDD↔RTC、延長版 Trafford Park→CRP 正常都行 2CC）。
15. 行程**已經過咗**過城段（或者根本唔經 MKT/SHL/EXS），就只需目的地啱，唔使分 1CC/2CC。
16. **Inbound = 向市中心，Outbound = 離開市中心**；分界喺過城段中間（MKT–SPS / MKT–PCG / SPS–EXS 之間）。

## D. 調頭（Turnback）
17. 調頭點分兩類：
    - **第 1 類（有 signal，常用）**：BDW(IB)、CLA(TB)、CNK(SG)、CRP(TB)、DCF(CT)、IWM(TB)、OLD(IB/OB)、PIC(OB)、PIC(SS)、QNS(IB/OB)、VEL(TB)、VIC(CT)、VIC(MG) + 各線總站 + 車廠（TRD/QRD）
    - **第 2 類（人手，司機落地轉 point）**：Sale Water Park、Roundthorn、Wythenshawe、Wharfside、Warren Bruce Rd 等 —— 到 TB 前一個站清客，**冇 route code，唔使處理**。
18. 載住乘客**唔會調頭**（99.99999% 情況），唯一例外係 MEC。
    → _App：TMS chain 只可以同方向前進，唔會建議走過龍再兜返轉頭。_
19. **MEC 特例**：所有車 Harbour City→MEC 之後**調頭**先去 Broadway（反方向同理）。所以 `v MEC` 班次 = **一個 IBIS 碼 + 兩組 LN/RC**（喺 MEC 斬開），**直達碼唔可以攞嚟用**。
20. 趕時間時可以跳過 MEC：**BDW ↔ HBC 直達**（要另一組 RC + 另一個 IBIS）。

## E. 車廠（Depot）— 按「路線方向入邊個閘」，唔係按線名
21. 車廠冇乘客目的地 —— IBIS set 去**閘前最後一個客站**，喺嗰度**清晒客**。清客站由 **from→to 條路實際入邊個閘**決定（睇中途站、單一方向），線名只係大約講法。
22. **TRD** 位於 OLD、TFB、FIR 三者之間，三個閘：
    - 由 **ALT 方向**返 → …**OLD** → TRD（閘 1）
    - 由 **EDD/AIR 方向**返 → …SWR…**FIR** → TRD（閘 3）
    - 由**其他任何方向（經市區）** → …CNK、**TFB** → TRD（閘 2）
    所以 Ashton 線、Rochdale 線（或 SHC 短版）去 TRD 都係 **TFB** 清客。三個閘之後**直入廠，唔使 NIS**。
    - **ECC／TRC 班次**（營運知識，app 唔顯示提示）：兩者匯合 POM 入城，同 TRD **相反方向**，必須先調頭。預設：TRC 喺 **DCF**（或行到 **CRP** 折返）；ECC 喺 **VEL(TB)** 或行到 **ASH**。Disruption 時可用其他有 signal 掉頭點 —— 呢個正正係要 TMS code 嘅原因。司機識做，app 只需照常俾第二段嘅碼（如 DCF→TRD、ASH→TRD）。
23. **QRD**：Bury 方向 → **ABM**；Rochdale 方向 → **MON**；經市區 → **VIC** 清客。ABM／VIC 之後嗰段**仲會經 QNS，要 IBIS 2（NIS）**；MON 入 Monsall 閘唔使。QNS 只係緊急/受阻時嘅清客選擇。
24. QRD→QNS(IB)：任何 LN 配 RC 48，到 QNS IB 月台再改下一個 RC。
24b. QRD 去市區方向而表上冇 QRD 嘅碼（例如 SAL、ASM、CLA(TB)）：app 要先出 RC 48 到 QNS(IB)，到咗月台先改下一個（借用嘅）LN／RC（司機 2026-12-31）。
24a. **QNS(OB)→QNS(IB) 同 QRD→QNS(IB) 一樣**（你 2026-07-27 補）：**LN 任何（`~` = Any）、RC 48、IBIS 2（Not In Service）**，同樣要喺 QNS IB 月台改下一個 RC。已加入 `data/TMS.csv`，唔係寫死喺 code —— 所以佢係第 26h 條「表上有明碼」嘅正常情況，唔算例外。
24a. IBIS 本質係**一個站名清單**，顯示可以向前或向後 roll（實體調頭就只有 MEC）。

## F. 月台／側線
25. 表入面有寫明 IB/OB/CT 嘅，係**有意思、唔同位置**：QNS 兩邊月台都做調頭 → QNS(IB)/QNS(OB) 分開揀；CRP、SHC 各有第三個 TB 月台。
26. IB/OB 一般情況摺埋入純站名（唔影響搜尋）；siding/TB/CT 就獨立列出。
26a. **市中心邊界站要 IB/OB/CT 齊晒獨立揀**：**PIC**(IB/OB/SS)、**VIC**(IB/CT/OB/MG)、**DCF**(IB/OB/CT)、**OLD**(IB/OB)。VIC(CT/OB) 只係表入面嘅記法，揀 CT 或 OB 都配到佢。呢啲站冇「淨碼」揀，一定要揀月台。
26c. **月台揀咗就要當真**：揀咗嘅月台冇碼設到時 —— 方向到唔到嘅 IB/OB 面（例：BRY→PIC(IB)、BRY→DCF(IB)、ALT→DCF(OB)）直接答「呢個方向到唔到，要調頭，冇單一碼」；方向到得到但冇專屬碼嘅（例：BRY→DCF(OB)）就註明「冇碼設到呢個面」再列出該站真正有嘅路線（會顯示真實月台 token，如 DCF (Centre platform)）—— **但呢句提示只喺真係有 TMS 路線到嗰個站先出**；如果得 IBIS（IBIS 表從來唔寫月台面），就唔會多此一舉（例：ALT→OLD(IB) 直接出 1002）。判斷方法見 26i。
26d. **Pass-through 嘅面要寫出嚟**：站有 IB/OB 面時，提示會按方向寫埋個面 —— ALT→OLD 顯示「sets to OLD(IB)」、BRY→OLD 顯示「sets to OLD(OB)」，唔會淨寫 OLD。
26f. **逆方向嘅月台面唔一定去唔到 —— 有專屬碼就當佢係一條路線**（你 2026-07-27 教）。順向會經過另一面嗰個站，但如果表上有碼真係設到你揀嗰個面，就照答，唔好拒絕：
    - **OLD(IB)**：由城嗰邊出嚟係掉頭 —— `… CNK > TFB > OLD(IB)`，用 `CNK→OLD(IB)` LN 1/2/3 · RC 29，喺 **CNK(OB) / CNK(SG) / TFB** 改 LN+RC。
    - **PIC(OB)**：Piccadilly 做總站一定用 OB —— `ASH >>> NIS > PIC(OB)`，`ASH→PIC(OB)` RC 34；正常過站係 `… NIS > PIC(IB) >>> ECC`。
    - **QNS(OB)**：由 Bury 方向落嚟用 `BRY→QNS(OB)` RC 38。
    真係冇任何碼設到嗰個面先拒絕（例：ALT→OLD(OB)、BRY→DCF(IB) 仍然係「呢個方向到唔到」）。
26g. **借後面嘅碼一定要夾啱月台面**：揀咗 DCF(IB) 唔可以借一個設到 DCF(CT) 嘅碼。表上有嗰個面嘅 row 就只借嗰啲；完全冇先退返落淨碼。
26i. **IB／OB 分界喺路段中間，唔係喺個站**（你 2026-07-27 教，之前寫錯咗）：

```
1CC          分界 = SPS ↔ MKT 之間嘅中點
1CC Branch   分界 = SPS ↔ PCG 之間嘅中點
2CC          分界 = SPS ↔ EXS 之間嘅中點

IB = 行緊埋向分界點        OB = 行緊離開分界點
```

車由 SPS 開出去 MKT，**未過中點之前仍然係 IB**，一過就即刻變 OB。所以：

```
BRY→ALT :  QNS(IB) VIC(IB) SHL(IB) MKT(IB) │ SPS(OB) DCF(OB) CNK(OB) OLD(OB) … ALT
ALT→BRY :  ALT … OLD(IB) TFB CNK(IB) DCF(IB) SPS(IB) │ MKT(OB) SHL(OB) VIC(OB) QNS(OB) … BRY
```

**舊寫法「以去 SPS 嘅路徑計」係錯嘅** —— 用 SPS 做中心，喺市中心一帶必然計錯，正正就係 VIC／DCF／PIC 出咁多錯嘅根源。

26j. **路線要由總站行到總站**，唔可以去到市中心邊界就當完（例：`ASH→ECC` 要 `ASH … NIS PIC(IB) PCG SPS DCF … ECC`，唔係去到 PIC 就停）。
26k. **有向月台連接表**：掉頭、側線、車廠閘嘅連接，全部逐條列喺 `data/LINKS.csv`（司機 2026-07-27 口述）。直通車喺每個站用邊個面，由站序 + 26i 分界算出嚟，唔會喺 CSV 重複。
26l. **顯示同選單維持現狀，唔好逐個站拆月台**（司機決定）：內部邏輯可以全部拆以求準確，但畫面唔可以加難度 —— 用家係司機，唔係 IT 人。線尾總站**除非特別講明否則唔拆**（PIC 係例外）。
26m. **入咗車廠，RC 就 drop 咗**（你 2026-07-27 教）。**穿過車廠係做得到嘅，但一定係兩段** —— 冇任何單一 RC 覆蓋得到，要喺車廠**重新入 LN + RC** 先走得。
    - 例：`ALT → OLD(OB)` 正常（雖然罕有）做法係 **`ALT >> OLD(IB) > TRD（換頭）> OLD(OB)`**，唔係入城喺 Cornbrook 側線掉頭。
    - 所以車廠同掉頭點一樣，係一個**掉頭點**，唔係一堵牆。**兩者成本相同** —— 你 2026-07-27 講明：喺 CNK(SG) 掉頭定係入 TRD 掉頭，一樣要入兩次 RC。所以淨係по距離揀（`ALT → OLD(OB)` 入 TRD 近啲；`BRY → OLD(IB)` 用 RC 29 近啲）。
26o. **「要入幾多次 RC」由 TMS 表決定，唔係由路網決定。** 路網只答「方向啱唔啱、要唔要掉頭」。有冇單一碼覆蓋成程，睇表：
    - `ALT → QRD` **係返廠，唔係普通到站**（你 2026-07-27 提）：LN/RC 得**一個**（LN 2 · RC 90／94），但 IBIS 有**兩段** —— 載客段到清客站（1005 `ALT→VIC`），再 IBIS 2（NIS）入廠。清客站睇入邊個閘（見第 21–23 條）。
    - `TRD → ALT` 表上有（LN 2 · RC 6）→ **一個碼**出到 ALT
    **出車廠唔係一定要換碼**（你 2026-07-27 更正咗我）—— 睇方向：
    - **QRD → Bury 方向**：表上有直接碼（`QRD→BRY` RC 56／57、`QRD→CRP` RC 89、`QRD→WFD` RC 55），一個碼就得
    - **QRD → 市中心方向**：**一定要先用 RC 48 出到 inbound line（QNS(IB)），再喺 QNS 換碼**
26n. **`CNK > OLD(IB)`（RC 29）唔可以跳過 TFB**：實際路徑係 `CNK(OB) > TFB(OB) > OLD(IB)` —— 喺 **Trafford Bar 嘅過渡線**（Gate 1 圖上 OLD02M／OLD03M／OLD11M）過去 inbound 軌，先埋到 Old Trafford 嘅 IB 月台。表上寫「CNK → OLD(IB)」係碼嘅寫法，唔係實際跳站。
26p. **要掉頭嘅行程，app 唔准砌第二段**（你 2026-07-27 定）：
    - 載客情況下 **99.99% 唔會掉頭**（唯一例外 MEC）；就算清咗客要掉頭，都當**兩程獨立行程**、逐程查碼。
    - 因為**掉頭點由 NMC（control）指示**，而且未必係最短路徑 —— app 猜第二段等於代 control 落指示。
    - 所以：出提示「呢個唔係直達，要掉頭 —— **打俾 NMC 問喺邊掉頭**，然後逐程查碼」，唔顯示第二段。
    - **例外（固定做法，兩段照出）**：`MEC` 換頭、`QRD／QNS(OB) → QNS(IB)` 嘅 **RC 48**。
26q. **揀咗月台就永遠寫住個月台，唔准退返做淨站名**（你 2026-07-27 定）。拆 `DCF(OB)` 出嚟本身就係為咗俾後台做**方向性查碼**，退返做 `DCF` 等於白拆。三種情況：
    1. **要掉頭先到得到**（例：`TRD → DCF(OB)`）→ 保留月台面，出「要掉頭、問 NMC」（同 `AIR → ECC` 一樣）
    2. **順路經過但冇碼終止喺度**（例：`BRY → DCF(OB)`）→ **當佢係中途站**，照四層次序：借最近嗰個碼（`RC 71 → DCF (Centre platform)`）+ 全線碼（`BRY → ALT` RC 1）
    3. **表上真係有碼設到**（例：`ALT → DCF(IB)` RC 75）→ 直接出
26r. **借碼唔可以改變路線**（你 2026-07-27 定，推翻咗之前嘅做法）：
    - 借碼嘅前提係「**同一條路線、同一方向**，只係個碼由後面嘅站開始」—— 所以 wind 前就啱。
    - **設到 `DCF(CT)` 嘅碼同設到 `DCF(OB)` 係兩條唔同嘅路。** 揾唔到 `DCF(OB)` 就攞 `DCF(CT)` 頂替 = **改道**，絕對唔可以。
    - 所以借碼**只可以借設到你揀嗰個月台嘅 row**；一個都冇，就當佢係中途站，行第 2、3 層（最近掉頭點 → 全線）。
26e. **Chain 唔可以行過目的地再折返**：一段 leg 如果物理上經過目的地（如 ALT→CNK 經過 OLD），唔可以當去嗰個目的地嘅一步。
26b. **月台一律由司機自己揀，app 唔好自動按方向推算** —— 終站往往用 CT（例：機場線 LN 6／RC 2／IBIS 7011 終 VIC(CT)），disruption 時又會改道去 VIC(CT)，方向推算唔可靠。
26h. **同一個站入面嘅移動：表上有明碼先出，冇就當同一個地方**（你 2026-07-27 定）。起點同終點係同一個站（例：VIC(CT)→VIC(IB)、PIC(IB)→PIC(SS)、OLD(IB)→OLD(OB)、CNK→CNK(SG)），**淨係當 TMS 表真係有嗰一行先俾碼**；冇就直接答「Origin and destination are the same.」，唔准借後面嘅碼、唔准砌 chain。理由：司機已經企咗喺佢揀嗰個位，砌出嚟嗰啲係另一段行程冒認呢一段，反而製造混亂。
    - 全網而家有 **3 個**同站移動有明碼：`VIC(CT)→VIC(MG)`、`VIC(OB)→VIC(MG)`（表上 VIC(CT/OB) 嗰行，見第 31 條）、`QNS(OB)→QNS(IB)`（LN Any／RC 48，見第 24a 條）。其餘 35 對一律答「同一個地方」。
    - 要加新嘅同站移動，**只需喺 `data/TMS.csv` 加一行**，唔使改 code。
27. 站名清單只有車站、冇 siding —— siding 只喺 TMS 出現：IWM(TB)、VEL(TB)（喺 SPC 同 VEL 之間，去嗰度 = 服務喺 SPC 完、之後入 TB）、CNK(SG)、PIC(SS)（起點 siding，下一站 PIC(IB)）、VIC(MG) 等。
28. **PIC 做總站只用 PIC(OB)**，PIC(IB) 從來唔做總站。DCF 有三個月台（CT/IB/OB）。
28a. **OLD 兩個面都要揀得到**：`OLD(IB)` 同 `OLD(OB)`，冇淨碼「OLD」（同 PIC/VIC/DCF/QNS 一致）。方向：**入城 = IB、離城 = OB**（你 2026-07-27 確認）—— ALT→OLD 停 OLD(IB)、BRY→OLD 停 OLD(OB)。`CNK→OLD(IB)`（LN 1/2/3、RC 29）係掉頭路線：由城嗰邊出嚟，過渡線埋入城軌嗰個 IB 月台，再開返入城。OLD(OB) 冇專屬碼，揀佢就出服務 OLD 嗰啲路線（BRY→OLD 1508/1608 等）。由 TFB 之前任何一點去 OLD **有兩個可能終點**：OLD(OB) = 正常過站，OLD(IB) = 掉頭（見 26f）。地圖：Trafford Bar Junction Gate 1，points OLD02M/OLD03M/OLD11M，O/B 喺上、I/B 喺下。ALT→TRD 實際行 `ALT > NAV … STR > OLD(IB) > TRD`。
29. **BRY↔PIC 例子**：乘客 IBIS 報 PIC（喺 PIC 清客），但 LN+RC 帶車入 PIC(SS)。
30. VEL(TB)：用「To VEL(TB)」碼去到 Velopark，再用「From VEL(TB)」碼入 siding，**未到 Etihad Campus 唔好 sync**。
31. VIC(CT)→VIC(MG) 經 stabling area；VIC(CT/OB)→VIC(MG) 經 outbound line。

## G. 揾碼次序（App 核心邏輯）
32. 無論 IBIS 定 TMS，揾碼次序都係：
    1. **專屬碼**（有就一定用）
    2. **最近嘅碼**（IBIS = 後面最近有碼嘅站，司機自己 roll 前；TMS = 最近可設嘅點/第 1 類調頭點）
    3. **全線預設**（該線終點服務）
    4. 之後先顯示「Every route you can set from X」俾司機自己揀
33. 上面所有建議必須**同一條路線、同一方向**。
34. IBIS 揾唔到專屬碼 → 提示：「No specific IBIS code from X — the nearest one is from Y」（唔使解釋機制，司機識）。
34a. **借用嘅 IBIS**（唔係專屬、又唔係全線預設，即由後面站借嚟）顯示時**加星號**，例：`1607*`。專屬碼／全線預設碼無星。
35. TMS 揾唔到專屬碼 → 提示：「There is no specific TMS code for the journey from A to B — please set the code as far as you can and re-check on arrival」。
36. 中途站（冇 RC set 到嘅站，例：BRK、DAN）→「No specific route code sets to X…Run a terminal service…set IBIS 2 on arrival」，然後照次序 32 顯示。
37. 司機通常只有 **5–10 秒**揾碼 —— 碼要大、要靚、要快揾到。

## H. 顯示／UI
38. 用語：**LN**、**RC**、**IBIS**；顯示次序 LN → RC → IBIS。
39. 畫面左右分：**左 = LN/RC**（多過一組就逐組列），**右 = IBIS**（碼 + 下面英文意思，例 ALT → OLD, Altrincham to Old Trafford）。
40. 所有碼顯示完先到附加提示。
41. 車廠提示簡化：「Remember to detrain passengers at XXX — the last stop before the gate」——**唔使提邊條線、邊班車**。
42. 揀站用下拉選單為主（唔好一開就彈鍵盤），打字搜尋做輔助。
43. 底部免責聲明：「These codes are for reference only. Always check against the Green Book, and call the NMC if you are in any doubt.」
44. 右上角 Install 掣教 iPhone（Safari）/ Android（Chrome）加到主畫面。
44a. **左上角日／夜掣**：三檔循環 ◐ 跟手機 → ☀︎ 淺色 → ☾ 深色，選擇會記住。
45. 底部「Works offline / Add to Home Screen」文字已移除。
46. Logo：白底紅框菱形「5」，要左右對稱。

## I. 站序（你逐條核對過）
- **Altrincham**：ALT NAV TMP BRK SAL DAN STR OLD TFB CNK DCF
- **Bury**：BRY RAD WFD BOB PRS HPK BKV CRP ABM QNS
- **Rochdale**：RTC ROC NEB KIN MIL NEH SHC DER OHM OHC OHK WWD FRE SOC HOL FAL NHM CEP MON
- **Airport**：AIR SHD PLH RBN WYC CRO BCH MAR RTH BAG MRD WPK NMR SWP BMR SWR CHO FIR TFB CNK DCF
- **Didsbury**：EDD DDV WDD BRT WTH SWR CHO FIR TFB CNK DCF
- **Eccles**：ECC LDW WST LGW BDW MEC HBC ANC SFQ EXQ POM CNK DCF
- **Trafford Park**：TRC EVC PWY VIL IWM WSD POM CNK DCF（臨時延長：…DCF –2CC– VIC QNS ABM CRP）
- **Ashton**：ASH ASW ASM AUD DYL CER EDL CLA VEL SPC HOT NIS PIC
- 所有到 CNK 嘅線都繼續去 DCF；DCF 之後係 SPS = 過城起點。
- 每條線**兩個方向係兩條路**（ALT→BRY 同 BRY→ALT 唔同碼）。

## J. 終點對（中途站揾「全線」用）
ALT↔BRY · ALT↔PIC(SS)/VEL(TB) · BRY↔PIC(SS) · ECC↔ASH · MEC↔ASH · MEC↔VEL(TB) · EDD↔SHC · EDD↔RTC · TRC↔DCF/CRP(TB) · AIR↔VIC
