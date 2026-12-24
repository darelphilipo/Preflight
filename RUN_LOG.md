# OpenCode Autonomous Run & Telemetry Log

Tracks wall-clock duration, timeouts, token usage, build/E2E health, and outcomes for every automated OpenCode run so chunk sizes and timeouts can be tuned over time.

| Date (UTC) | Run ID | Workflow | Duration | Timed Out | Tokens / Usage | Build | E2E (Mob+Web) | Outcome | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-11-29 | bootstrap | autopilot | n/a | no | n/a | pass | n/a | main (`c9ca2f5`) | Completed T1 Vite PWA shell before telemetry enabled |
| 2026-11-29 | T2a | autopilot | ~15 min | no | n/a | pass | pass (10/10, mobile+desktop) | T2a done | Added dual-viewport Playwright gate; negative-control verified console-error + overflow assertions actually fail |
| 2026-11-29 18:13 | #4 | autopilot | 504s | no | 1.7m tokens | pass | pass | main | exit=0 |
| 2026-11-29 18:30 | #5 | autopilot | 298s | no | 7m tokens | pass | pass | main | exit=0 |
| 2026-11-29 18:45 | #6 | autopilot | 364s | no | 2.4m tokens | pass | pass | main | exit=0 |
| 2026-11-29 18:54 | #7 | autopilot | 213s | no | 1.7m tokens | pass | pass | main | exit=0 |
| 2026-11-29 19:01 | #8 | autopilot | 251s | no | 3m tokens | pass | pass | main | exit=0 |
| 2026-11-29 19:14 | #7 | bot (#1) | 492s | no | n/a | pass | pass | pr | issue #1 |
| 2026-11-29 19:30 | #9 | autopilot | 691s | no | 9.7m tokens | pass | pass | main | exit=0 |
| 2026-11-29 19:54 | #10 | autopilot | 342s | no | 3.2m tokens | pass | pass | main | exit=0 |
| 2026-11-30 02:15 | #11 | autopilot | 508s | no | 2.9m tokens | pass | pass | main | exit=0 |
| 2026-11-30 04:52 | #8 | bot (#3) | 627s | no | n/a | pass | pass | pr | issue #3 |
| 2026-11-30 05:16 | #9 | bot (#5) | 639s | no | n/a | pass | pass | pr | issue #5 |
| 2026-11-30 07:01 | #13 | autopilot | 534s | no | 3m tokens | pass | pass | main | exit=0 |
| 2026-11-30 07:51 | #14 | autopilot | 710s | no | 5m tokens | pass | pass | main | exit=0 |
| 2026-11-30 08:03 | #15 | autopilot | 387s | no | 1.5m tokens | pass | pass | main | exit=0 |
| 2026-11-30 09:21 | #16 | autopilot | 340s | no | 1.3m tokens | pass | pass | main | exit=0 |
| 2026-11-30 10:04 | #10 | bot (#7) | 491s | no | n/a | pass | pass | pr | issue #7 |
| 2026-11-30 10:55 | #17 | autopilot | 376s | no | 2.8m tokens | pass | pass | main | exit=0 |
| 2026-11-30 11:14 | #18 | autopilot | 542s | no | 2.8m tokens | pass | pass | main | exit=0 |
| 2026-11-30 11:29 | #19 | autopilot | 341s | no | 3.1m tokens | pass | pass | main | exit=0 |
| 2026-11-30 12:13 | #20 | autopilot | 745s | no | 4.5m tokens | pass | pass | main | exit=0 |
| 2026-11-30 12:35 | #22 | autopilot | 837s | no | 4.6m tokens | pass | pass | main | exit=0 |
| 2026-11-30 13:02 | #23 | autopilot | 440s | no | 4.1m tokens | pass | pass | main | exit=0 |
| 2026-11-30 13:32 | #24 | autopilot | 422s | no | 2.9m tokens | pass | pass | main | exit=0 |
| 2026-11-30 14:07 | #25 | autopilot | 734s | no | 4.5m tokens | pass | pass | main | exit=0 |
| 2026-11-30 14:43 | #26 | autopilot | 527s | no | 7.3m tokens | pass | pass | main | exit=0 |
| 2026-11-30 15:33 | #11 | bot (#9) | 419s | no | n/a | pass | pass | pr | issue #9 |
| 2026-11-30 15:59 | #12 | bot (#10) | 977s | no | n/a | pass | pass | pr | issue #10 |
| 2026-11-30 16:11 | #13 | bot (#12) | 334s | no | n/a | pass | pass | pr | issue #12 |
| 2026-11-30 17:15 | #27 | autopilot | 735s | no | 7.1m tokens | pass | pass | main | exit=0 |
| 2026-11-30 17:45 | #28 | autopilot | 358s | no | 2.4m tokens | pass | pass | main | exit=0 |
| 2026-11-30 19:21 | #29 | autopilot | 493s | no | 4.6m tokens | pass | pass | main | exit=0 |
| 2026-11-30 19:45 | #14 | bot (#15) | 637s | no | 6m tokens | pass | pass | pr | issue #15 |
| 2026-11-30 20:07 | #15 | bot (#17) | 352s | no | n/a | pass | pass | pr | issue #17 |
| 2026-11-30 20:30 | #30 | autopilot | 813s | no | 9.3m tokens | pass | pass | main | exit=0 |
| 2026-11-30 20:54 | #31 | autopilot | 583s | no | 5.8m tokens | pass | pass | main | exit=0 |
| 2026-11-30 21:17 | #32 | autopilot | 608s | no | 5.3m tokens | pass | pass | main | exit=0 |
| 2026-11-30 21:33 | #33 | autopilot | 549s | no | 5.8m tokens | pass | pass | main | exit=0 |
| 2026-12-01 03:15 | #34 | autopilot | 1080s | yes | 4m tokens | pass | pass | checkpoint | exit=137 |
| 2026-12-01 04:39 | #35 | autopilot | 582s | no | 7.9m tokens | pass | pass | main | exit=0 |
| 2026-12-01 05:25 | #36 | autopilot | 762s | no | 7.3m tokens | pass | pass | main | exit=0 |
| 2026-12-01 06:13 | #37 | autopilot | 600s | no | 8.5m tokens | pass | pass | main | exit=0 |
| 2026-12-01 08:50 | #38 | autopilot | 539s | no | 7.3m tokens | pass | pass | main | exit=0 |
| 2026-12-01 09:59 | #39 | autopilot | 565s | no | 5.6m tokens | pass | pass | main | exit=0 |
| 2026-12-01 10:31 | #16 | bot (#19) | 1080s | yes | n/a | pass | fail | pr | issue #19 |
| 2026-12-01 11:07 | #40 | autopilot | 503s | no | 6m tokens | pass | pass | main | exit=0 |
| 2026-12-01 11:39 | #41 | autopilot | 505s | no | 6.6m tokens | pass | pass | main | exit=0 |
| 2026-12-01 12:17 | #42 | autopilot | 843s | no | 7.7m tokens | pass | pass | main | exit=0 |
| 2026-12-01 12:56 | #43 | autopilot | 489s | no | 7.3m tokens | pass | pass | main | exit=0 |
| 2026-12-01 13:59 | #44 | autopilot | 392s | no | 3m tokens | pass | pass | main | exit=0 |
| 2026-12-01 15:13 | #45 | autopilot | 460s | no | 4.7m tokens | pass | pass | main | exit=0 |
| 2026-12-01 15:57 | #46 | autopilot | 580s | no | 5.9m tokens | pass | pass | main | exit=0 |
| 2026-12-01 16:14 | #47 | autopilot | 499s | no | 7.1m tokens | pass | pass | main | exit=0 |
| 2026-12-01 16:32 | #48 | autopilot | 367s | no | 4.7m tokens | pass | pass | main | exit=0 |
| 2026-12-01 17:09 | #17 | bot (#21) | 925s | no | n/a | pass | fail | pr | issue #21 |
| 2026-12-01 18:04 | #50 | autopilot | 347s | no | 5.7m tokens | pass | pass | main | exit=0 |
| 2026-12-01 18:27 | #51 | autopilot | 480s | no | , tokens | pass | pass | main | exit=0 |
| 2026-12-01 19:27 | #53 | autopilot | 339s | no | , tokens | pass | pass | main | hint=T14b, exit=0 |
| 2026-12-01 19:51 | #54 | autopilot | 326s | no | 5.4m tokens | pass | pass | main | exit=0 |
| 2026-12-01 20:19 | #55 | autopilot | 828s | no | 18.5m tokens | pass | pass | no-op | exit=0 |
| 2026-12-01 20:43 | #56 | autopilot | 478s | no | , Tokens | pass | pass | main | exit=0 |
| 2026-12-01 21:20 | #57 | autopilot | 525s | no | , Tokens | pass | pass | main | exit=0 |
| 2026-12-01 23:07 | #58 | autopilot | 286s | no | 4.9m tokens | pass | pass | main | exit=0 |
| 2026-12-02 04:03 | #59 | autopilot | 433s | no | 6.1m tokens | pass | pass | main | exit=0 |
| 2026-12-02 05:22 | #60 | autopilot | 327s | no | 6.4m tokens | pass | fail | no-op | exit=0 |
| 2026-12-02 09:25 | #61 | autopilot | 447s | no | 4m tokens | pass | pass | main | exit=0 |
| 2026-12-02 09:41 | #62 | autopilot | 343s | no | 6.1m tokens | pass | pass | main | exit=0 |
| 2026-12-02 10:10 | #63 | autopilot | 734s | no | 12.2m tokens | pass | pass | main | exit=0 |
| 2026-12-02 12:56 | #64 | autopilot | 2s | no | 0 tokens | pass | pass | no-op | exit=1 |
| 2026-12-02 13:35 | #65 | autopilot | 2s | no | 0 tokens | pass | pass | no-op | exit=1 |
| 2026-12-02 19:43 | #66 | autopilot | 2s | no | 0 tokens | pass | pass | no-op | exit=1 |
| 2026-12-02 20:21 | #67 | autopilot | 453s | no | 4.2m tokens | pass | pass | main | exit=0 |
| 2026-12-02 20:49 | #68 | autopilot | 368s | no | 2.5m tokens | pass | pass | main | exit=0 |
| 2026-12-02 21:18 | #69 | autopilot | 233s | no | 4.3m tokens | pass | pass | main | exit=0 |
| 2026-12-02 21:33 | #70 | autopilot | 338s | no | 3.6m tokens | pass | pass | main | exit=0 |
| 2026-12-03 03:54 | #71 | autopilot | 148s | no | 707.4k tokens | pass | pass | main | exit=0 |
| 2026-12-03 04:23 | #72 | autopilot | 362s | no | , Tokens | pass | fail | checkpoint | exit=0 |
| 2026-12-03 04:48 | #73 | autopilot | 365s | no | , Tokens | pass | pass | main | exit=0 |
| 2026-12-03 05:21 | #74 | autopilot | 421s | no | , tokens | pass | fail | checkpoint | exit=0 |
| 2026-12-03 06:09 | #75 | autopilot | 455s | no | 3.5m tokens | pass | pass | main | exit=0 |
| 2026-12-03 06:37 | #76 | autopilot | 480s | no | 5m tokens | pass | pass | main | exit=0 |
| 2026-12-03 07:31 | #77 | autopilot | 190s | no | 1.4m tokens | pass | fail | checkpoint | exit=0 |
| 2026-12-03 10:52 | #78 | autopilot | 1116s | no | 4m tokens | pass | pass | main | exit=0 |
| 2026-12-03 11:14 | #18 | bot (#23) | 716s | no | n/a | pass | pass | pr | issue #23 |
| 2026-12-03 12:01 | #79 | autopilot | 323s | no | 3.2m tokens | pass | pass | main | exit=0 |
| 2026-12-03 14:25 | #80 | autopilot | 497s | no | 3.6m tokens | pass | pass | main | exit=0 |
| 2026-12-03 14:41 | #81 | autopilot | 241s | no | 1m tokens | pass | pass | main | exit=0 |
| 2026-12-03 16:38 | #82 | autopilot | 468s | no | 3.1m tokens | pass | pass | main | exit=0 |
| 2026-12-03 16:57 | #19 | bot (#25) | 439s | no | n/a | pass | pass | pr | issue #25 |
| 2026-12-03 17:51 | #20 | bot (#27) | 995s | no | 1m tokens | pass | fail | pr | issue #27 |
| 2026-12-03 18:22 | #21 | bot (#29) | 1080s | yes | n/a | pass | fail | pr | issue #29 |
| 2026-12-03 18:47 | #83 | autopilot | 487s | no | , tokens | pass | fail | checkpoint | exit=0 |
| 2026-12-03 20:37 | #22 | bot (#31) | 159s | no | n/a | pass | fail | pr | issue #31 |
| 2026-12-03 21:21 | #84 | autopilot | 410s | no | 1.8m tokens | pass | fail | checkpoint | exit=0 |
| 2026-12-04 05:31 | #23 | bot (#33) | 782s | no | n/a | pass | pass | pr | issue #33 |
| 2026-12-04 05:49 | #85 | autopilot | 308s | no | 2.7m tokens | pass | pass | main | exit=0 |
| 2026-12-04 06:17 | #86 | autopilot | 405s | no | 2.4m tokens | pass | pass | main | exit=0 |
| 2026-12-04 07:16 | #87 | autopilot | 160s | no | 1.8m tokens | pass | pass | main | exit=0 |
| 2026-12-04 08:10 | #88 | autopilot | 476s | no | 3.9m tokens | pass | pass | main | exit=0 |
| 2026-12-04 08:33 | #24 | bot (#35) | 276s | no | n/a | pass | pass | pr | issue #35 |
| 2026-12-04 09:12 | #89 | autopilot | 396s | no | 2.5m tokens | pass | pass | main | exit=0 |
| 2026-12-04 09:32 | #90 | autopilot | 515s | no | 7.4m tokens | pass | pass | main | exit=0 |
| 2026-12-04 09:51 | #25 | bot (#37) | 390s | no | n/a | pass | pass | pr | issue #37 |
| 2026-12-04 10:04 | #91 | autopilot | 159s | no | 1.3m tokens | pass | pass | main | exit=0 |
| 2026-12-04 10:30 | #26 | bot (#39) | 836s | no | n/a | pass | pass | pr | issue #39 |
| 2026-12-04 10:55 | #92 | autopilot | 296s | no | 2m tokens | pass | pass | main | exit=0 |
| 2026-12-04 11:27 | #27 | bot (#41) | 873s | no | n/a | pass | fail | pr | issue #41 |
| 2026-12-04 11:52 | #28 | bot (#43) | 218s | no | n/a | pass | fail | pr | issue #43 |
| 2026-12-04 12:51 | #30 | bot (#47) | 717s | no | n/a | pass | fail | pr | issue #47 |
| 2026-12-04 12:28 | #29 | bot (#45) | 1073s | no | n/a | pass | fail | pr | issue #45 |
| 2026-12-04 13:44 | #32 | bot (#49) | 703s | no | n/a | pass | pass | pr | issue #49 |
| 2026-12-04 16:17 | #33 | bot (#51) | 1080s | yes | n/a | pass | fail | pr | issue #51 |
| 2026-12-04 16:47 | #34 | bot (#53) | 234s | no | n/a | pass | fail | pr | issue #53 |
| 2026-12-04 17:25 | #35 | bot (#55) | 618s | no | n/a | pass | fail | pr | issue #55 |
| 2026-12-04 18:16 | #36 | bot (#57) | 643s | no | n/a | pass | fail | pr | issue #57 |
| 2026-12-04 18:44 | #37 | bot (#59) | 1080s | yes | n/a | pass | pass | pr | issue #59 |
| 2026-12-04 19:22 | #38 | bot (#61) | 414s | no | n/a | pass | pass | pr | issue #61 |
| 2026-12-04 19:48 | #39 | bot (#63) | 590s | no | n/a | pass | pass | pr | issue #63 |
| 2026-12-04 21:24 | #41 | bot (#66) | 174s | no | n/a | pass | fail | pr | issue #66 |
| 2026-12-05 11:19 | #42 | bot (#68) | 332s | no | n/a | pass | fail | pr | issue #68 |
| 2026-12-05 12:36 | #44 | bot (#72) | 639s | no | n/a | pass | fail | pr | issue #72 |
| 2026-12-05 19:23 | #45 | bot (#75) | 815s | no | n/a | pass | fail | pr | issue #75 |
| 2026-12-05 20:05 | #46 | bot (#77) | 395s | no | n/a | pass | fail | pr | issue #77 |
| 2026-12-06 05:19 | #47 | bot (#79) | 259s | no | n/a | pass | fail | pr | issue #79 |
| 2026-12-06 05:50 | #48 | bot (#81) | 294s | no | n/a | pass | fail | pr | issue #81 |
| 2026-12-06 07:55 | #49 | bot (#83) | 420s | no | n/a | pass | fail | pr | issue #83 |
| 2026-12-06 08:47 | #50 | bot (#85) | 615s | no | n/a | pass | fail | pr | issue #85 |
| 2026-12-06 10:03 | #51 | bot (#87) | 420s | no | n/a | pass | fail | pr | issue #87 |
| 2026-12-06 13:34 | #52 | bot (#89) | 526s | no | n/a | pass | fail | pr | issue #89 |
| 2026-12-06 13:58 | #53 | bot (#91) | 413s | no | n/a | pass | fail | pr | issue #91 |
| 2026-12-06 14:31 | #54 | bot (#93) | 258s | no | n/a | pass | fail | pr | issue #93 |
| 2026-12-06 15:16 | #55 | bot (#95) | 849s | no | n/a | pass | fail | pr | issue #95 |
| 2026-12-06 15:52 | #56 | bot (#97) | 122s | no | n/a | pass | fail | pr | issue #97 |
| 2026-12-07 12:50 | #57 | bot (#99) | 675s | no | n/a | pass | fail | pr | issue #99 |
| 2026-12-07 13:34 | #58 | bot (#101) | 632s | no | n/a | pass | fail | pr | issue #101 |
| 2026-12-07 15:13 | #59 | bot (#104) | 647s | no | n/a | pass | fail | pr | issue #104 |
| 2026-12-07 16:00 | #60 | bot (#106) | 1080s | yes | n/a | pass | fail | pr | issue #106 |
| 2026-12-07 17:02 | #61 | bot (#108) | 509s | no | n/a | pass | fail | pr | issue #108 |
| 2026-12-07 17:31 | #62 | bot (#110) | 167s | no | n/a | pass | fail | pr | issue #110 |
| 2026-12-09 07:34 | #63 | bot (#112) | 955s | no | n/a | pass | fail | pr | issue #112 |
| 2026-12-09 08:08 | #64 | bot (#113) | 843s | no | n/a | pass | fail | pr | issue #113 |
| 2026-12-09 08:48 | #65 | bot (#115) | 491s | no | n/a | pass | fail | pr | issue #115 |
| 2026-12-09 15:52 | #66 | bot (#117) | 466s | no | n/a | pass | fail | pr | issue #117 |
| 2026-12-09 17:45 | #67 | bot (#119) | 477s | no | n/a | pass | fail | pr | issue #119 |
| 2026-12-09 18:20 | #68 | bot (#121) | 1080s | yes | n/a | pass | fail | pr | issue #121 |
| 2026-12-09 18:49 | #69 | bot (#123) | 661s | no | n/a | pass | pass | pr | issue #123 |
| 2026-12-09 20:04 | #70 | bot (#125) | 435s | no | n/a | pass | pass | pr | issue #125 |
| 2026-12-14 17:18 | #71 | bot (#127) | 760s | no | n/a | pass | pass | pr | issue #127 |
| 2026-12-14 18:25 | #72 | bot (#129) | 108s | no | n/a | pass | pass | pr | issue #129 |
| 2026-12-16 07:03 | #73 | bot (#131) | 167s | no | n/a | pass | pass | pr | issue #131 |
| 2026-12-18 18:12 | #74 | bot (#133) | 285s | no | n/a | pass | pass | pr | issue #133 |
| 2026-12-22 18:03 | #75 | bot (#135) | 256s | no | 2m tokens | pass | pass | pr | issue #135 |
| 2026-12-24 12:59 | #89 | bot (#155) | 1s | no | n/a | pass | pass | pr | issue #155 |
| 2026-12-23 19:45 | #76 | bot (#137) | 253s | no | n/a | pass | pass | pr | issue #137 |
| 2026-12-24 06:42 | #78 | bot (#138) | 991s | no | 2m tokens | pass | pass | pr | issue #138 |
| 2026-12-24 07:32 | #79 | bot (#139) | 487s | no | 2m tokens | pass | pass | pr | issue #139 |
| 2026-12-24 07:52 | #80 | bot (#140) | 219s | no | n/a | pass | pass | pr | issue #140 |
| 2026-12-24 08:10 | #81 | bot (#141) | 432s | no | , tokens | pass | pass | pr | issue #141 |
| 2026-12-24 09:46 | #82 | bot (#142) | 589s | no | , tokens | pass | pass | pr | issue #142 |
| 2026-12-24 10:55 | #83 | bot (#143) | 179s | no | n/a | pass | pass | pr | issue #143 |
| 2026-12-24 11:22 | #84 | bot (#144) | 706s | no | n/a | pass | pass | pr | issue #144 |
| 2026-12-24 11:45 | #85 | bot (#145) | 282s | no | n/a | pass | pass | pr | issue #145 |
| 2026-12-24 12:33 | #87 | bot (#146) | 627s | no | n/a | pass | pass | pr | issue #146 |
| 2026-12-24 13:29 | #89 | bot (#155) | 404s | no | , tokens | pass | pass | pr | issue #155 |
| 2026-12-24 13:49 | #90 | bot (#158) | 352s | no | n/a | pass | fail | pr | issue #158 |
| 2026-12-24 15:27 | #91 | bot (#162) | 315s | no | n/a | pass | fail | pr | issue #162 |
| 2026-12-24 16:55 | #92 | bot (#163) | 1080s | yes | n/a | pass | fail | pr | issue #163 |
| 2026-12-24 17:39 | #93 | bot (#164) | 1080s | yes | , tokens | pass | fail | pr | issue #164 |
| 2026-12-24 18:17 | #94 | bot (#168) | 135s | no | n/a | pass | pass | pr | issue #168 |
