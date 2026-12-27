# How the forecast was tested

The site's forecast is the last price with a range around it. This page says how that method was chosen, what it scored
and what the test does not show. The code is in `backend/utils/predictions.js`. The [up/down model](#the-updown-model) and the
[signal score](#the-signal-score) were tested on the same stocks, the [second opinion](#the-second-opinion) on others.

## Rules

They were written down on 26 December 2026, before any result was seen. Only the last one came later: after the methods were
developed, but before the second group was scored.

- 224 US stocks were divided at random into two groups of 112.
- Methods were developed on the first group only, with prices from 2006 to the end of 2021.
- The second group was scored once, after the methods were final: one forecast per stock on every 20th trading day from
  3 January 2022 to 17 September 2026. That is 60 dates and 6,720 forecasts.
- A method may read the stock's own daily prices, and those of the S&P 500 fund SPY, up to the day of the forecast: at most
  1,260 days. None of the methods below ended up using SPY.
- Miss: the distance between forecast and price, in percent of the last price, after 5, 20 and 60 trading days.
- Range: the price should end inside the 80% range about 80% of the time. The range score is the width of the range plus
  ten times the distance by which the price missed it, in percent of the last price. Lower is better.
- Chance: all stocks on one date move together, so they count as one result. Dates are joined into 20 blocks of 60 trading
  days, and every interval below is a 95% interval over those blocks.
- The new method replaces the old one only if its miss is smaller by more than chance and it is no worse than assuming that
  the price stays put. The range is judged by itself in the same way.
- Of two final candidates the simpler is used, unless the other one's range is better by more than chance.

## Results

| Method | Miss after 5 / 20 / 60 days | Inside the 80% range | Range score |
|---|---|---|---|
| One-year trend continued (the site before) | 4.25% / 8.81% / 16.42% | 83 / 83 / 82% | 20.6 / 39.8 / 73.7 |
| Half of the four-year trend | 4.20% / 8.54% / 15.06% | 83 / 83 / 81% | 20.4 / 39.0 / 68.5 |
| Last price kept, range from the volatility of one year | 4.19% / 8.50% / 14.90% | 83 / 83 / 82% | 20.4 / 38.9 / 68.1 |
| Last price kept, a more complex new range | 4.19% / 8.50% / 14.90% | 79 / 79 / 79% | 19.9 / 38.3 / 67.1 |
| **Last price kept, new range (used now)** | 4.19% / 8.50% / 14.90% | 79 / 79 / 79% | 20.2 / 38.6 / 66.8 |

- Against the old method, the miss is smaller by 4.7% (3.3 to 6.0%) and the range score better by 4.7% (2.4 to 7.1%), on
  average over the three distances. Both are more than chance.
- Nothing beat assuming that the price stays put. That is why the forecast names no direction.
- Most of the gain comes from dropping the trend. Against a range from one year of volatility around the same last price, the
  new range is better by 1.1%, which chance can explain (0.4% worse to 2.7% better).
- The more complex range was better than the one used by 0.6%, which chance can explain too, so the simpler one is used.

## The method

For each of the next 60 trading days, h = 1 to 60, the 80% range runs from `last × exp(−w(h))` to `last × exp(w(h))`:

```
x_j  = ln(highest / lowest) − 0.5 × ln(close / previous close)      j = 1 is the newest day
       highest and lowest are taken from the day's high, low and close and the previous close
       without a high or a low, or when the two are equal:
       x_j = 1.75 × |ln(close / previous close)| − 0.5 × ln(close / previous close)
g_j  = 1 / (j + h)²
w(h) = 0.87 × √h × Σ(g_j × x_j) / Σ(g_j), at least 0.001 and never less than w(h − 1)
```

A near day leans on the latest moves and a far one on many. A fall widens the range more than a rise of the same size. The 68
and 95% ranges are the same with w × 0.994 / 1.282 and w × 1.960 / 1.282; they were not tested.

The server drops days without a price first and needs 126 finished days. A session still trading sets the last price, but it
is not one of the days j. `backend/tests/predictions.test.js` compares the server with the Python version that was scored,
to nine digits.

The rule for an equal high and low came after the test. Mutual funds have one price a day, and without it their range held
only four or five prices in ten.

## Limits

- The stocks are ones still listed today. Those that went bankrupt or were taken over are missing, so misses in real use are
  probably larger than these.
- The range held 79% of prices after 60 days overall, but not every year:

  | Forecasts made in | 2022 | 2023 | 2024 | 2025 | 2026 |
  |---|---|---|---|---|---|
  | Inside the 80% range after 60 days | 83% | 77% | 75% | 77% | 83% |

  Stocks also miss together. Of the forecasts made on 14 January 2025, half ended outside.
- No method that reads only prices sees a crash coming.
- The site gives the method one year of prices and the test gave it up to five. On the first group of stocks this makes
  almost no difference: 78.9% instead of 79.3% inside the range after 60 days, and range scores within 0.2%. This was
  checked after the test and changed nothing in the method.
- Only US stocks were tested, always from finished days. Funds, coins, foreign listings and forecasts made during a session
  were not.
- Prices are adjusted for splits and leave out dividends.

## The up/down model

The site used to show a "chance of a rise" over the next 5 trading days, from `backend/utils/classifier.js`. It was tested as it
was; nothing was tuned. The rule was written before any result: the chance stays on the page only if, on the second group of
stocks from January 2022 on, its Brier score is lower than both of these by more than chance:

- always saying 50%;
- always saying 53%, the share of rises in the first group up to 2021.

The Brier score is the squared distance between the stated chance and what happened (1 for a rise, 0 for none). Lower is better.

| 14,000 forecasts, 3 January 2022 to 11 December 2026 | Brier score | Up/down model against it |
|---|---|---|
| Up/down model | 0.277 | |
| Always 50% | 0.250 | worse by 0.027 (0.022 to 0.033) |
| Always 53% | 0.251 | worse by 0.026 (0.022 to 0.032) |

It was right 49.0% of the time and always saying "up" was right 49.4%, a difference that chance can explain. When it said 65%
or more, on average 74%, prices rose 49% of the time. It is therefore gone from the stock page, the scan, the assistant and
the record. Only Evaluate Models still shows it, as not used, beside how it did on the stock.

## The signal score

The score was also tested as it is, with the default weights, and nothing was tuned. The rule was written before any result: the
page may suggest that the score says something about later prices only if, after 20 or 60 days, one of these is above zero by
more than chance:

- the rank correlation between the scores and the later moves of the stocks on one day: 1 if the higher score always rose more, 0
  if the two have nothing to do with each other;
- the average later move of the stocks rated Buy less that of the stocks rated Sell on the same day.

| 13,328 scores, 3 January 2022 to 17 September 2026 | After 5 days | After 20 days | After 60 days |
|---|---|---|---|
| Rank correlation | 0.007 (−0.013 to 0.034) | 0.005 (−0.014 to 0.028) | −0.003 (−0.023 to 0.021) |
| Buy less Sell | +0.24% (−0.05 to +0.62) | +0.46% (−0.26 to +1.35) | +0.32% (−0.64 to +1.54) |

All six are within chance. The score describes how the price has moved, and the page says so.

## The second opinion

The page says that TimesFM, an AI model from Google, missed by 12.8% after 60 days and the main forecast by 12.1%. Those
figures come from an earlier and separate test. It covers 48 large US companies and the funds SPY and QQQ, none of them among
the 224 stocks above, with one forecast each on every fifth trading day from 1 October 2025 to 30 September 2026. That is 51
dates and 2,550 forecasts. TimesFM read the last 1,024 daily prices as logarithms, as the daily job does. That setting was
chosen on forecasts from 2021 to 2025.

| 2,550 forecasts | Miss after 5 / 20 / 60 days |
|---|---|
| TimesFM | 3.29% / 6.87% / 12.83% |
| Last price kept, as in the main forecast | 3.24% / 6.66% / 12.09% |

After 60 days TimesFM missed by 0.7 points more (0.1 to 1.4). One year holds only five separate stretches of that length, so
the interval is rough.

12.1% is less than the 14.90% above because prices of large companies move less, not because of the period: on the 112 stocks
the last price missed by 16.0% for forecasts made in 2025 and by 14.9% for those made in 2026.

## Stocks

Developed on:

AAP, AEO, AFL, AGCO, ALK, ALLY, AMCR, ANF, AOS, APA, ARE, ARW, AZO, BBY, BIO, BKR, BWA, CAG, CAR, CARG, CE, CF,
CHRW, CI, CLX, CNC, CNP, COF, CPRT, CTAS, CVNA, DAL, DAN, DG, DINO, DKS, DOV, DVN, DXCM, EIX, EMN, ENTG, EOG, EPAM,
EQT, ETSY, EXPE, F, FAST, FDX, FIVE, FMC, FTNT, GAP, GNRC, GOGO, GPN, GT, HAS, HBAN, HRL, HSY, HUM, ILMN, IP, IRM,
JBHT, JBLU, KMX, LVS, LYFT, M, MGM, MKC, MOS, MRNA, MTCH, NCLH, NUE, NVAX, ON, OXY, PENN, PLUG, POOL, PPG, PTON,
RIG, RL, RUN, SEDG, SJM, STLD, STX, SWKS, SYF, TRIP, UAA, UAL, ULTA, VFC, VRTX, WDC, WHR, WSM, WU, WYNN, YELP, YETI,
Z, ZM, ZS

Scored on:

AAL, ABNB, ACHC, ADM, AIG, AKAM, ALB, ALGN, AMC, APD, ATI, AXON, BAX, BBWI, BEN, BIIB, BLDR, BYD, CAH, CCL, CDW,
CHD, CINF, CMG, COLM, COO, CPB, CROX, CSX, CTVA, CZR, DECK, DHI, DLTR, DOCU, DPZ, DRI, EBAY, ECL, EL, ENPH, FCX,
FFIV, FLR, FSLR, GEO, GIS, GPC, GRMN, HAL, HELE, HIG, HOG, HP, HPQ, ICE, INCY, ISRG, JACK, KBH, KEY, KHC, KIM, KR,
KSS, LAD, LEN, LKQ, LUV, LYV, MAR, MAT, MHK, MTN, MU, NEM, NTAP, OKE, OLN, OMC, ORLY, PAYC, PHM, PII, PINS, RCL,
REGN, RH, RIOT, ROST, SAM, SBAC, SIRI, SNAP, SPG, SWK, SYY, TDOC, TGT, TPR, TSN, TTWO, TWLO, U, UPST, URBN, URI,
VLO, W, WEN, XRAY, ZION
