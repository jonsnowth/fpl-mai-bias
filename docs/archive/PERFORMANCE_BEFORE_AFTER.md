# Transfer API performance

The production baseline uses team 100, horizon 5 and sequential requests to the Render origin. All timings are end to end from the workstation.

| Scenario | Requests | Median | P75 |
| --- | ---: | ---: | ---: |
| Before, normal | 5 successful | 1.424 s | 1.866 s |
| Before, forced refresh | 4 successful of 5 | 12.594 s | 15.608 s |
| Local optimizer before | 7 | 285.26 ms | 290.31 ms |
| Local optimizer after | 7 | 195.30 ms | 216.63 ms |

The forced refresh sample also returned one HTTP 502. Forced refresh invalidates shared projections and allows the solver to run again. The first normal request after server startup remains dependent on external data and warm caches. The local optimizer comparison used identical inputs and verified identical full response payloads on every pair. The server logs context and search time on uncached runs to help diagnose the remaining cold path. Production results after publishing are recorded in the local QA logs.
 
## Production after deploy

| Scenario | HTTP 200 | Median | P75 |
| --- | ---: | ---: | ---: |
| Normal | 5/5 | 0.561 s | 0.561 s |
| Forced refresh | 5/5 | 7.890 s | 10.878 s |

The first normal request took 9.213 s. Subsequent normal requests took 0.478–0.561 s within the 45-second cache lifetime. Forced refresh took 5.485–11.256 s. This is a small workstation sample with variable upstream and server conditions. The local optimizer benchmark isolates the code change. Raw samples are recorded in test-results/transfer-baseline.txt and test-results/transfer-after.txt.

## Follow-up on cold requests and forced recalculation

Team 100, horizon 5, direct to Render. Each row has five successful sequential requests. Distinct recommendation keys use bank overrides 11–15 while retaining shared forecasts. This does not simulate restarting the server for every request.

| Scenario | Before median | After median | Before P75 | After P75 |
| --- | ---: | ---: | ---: | ---: |
| Distinct recommendation keys during first post-deploy sample | 1.062 s | 2.647 s | 1.360 s | 2.876 s |
| Force recalculation | 6.295 s | 2.364 s | 6.462 s | 2.678 s |

The first distinct request after release took 10.777 s. The first post-deploy set included startup warming, so it does not isolate server startup or guarantee a cold-cache improvement. The follow-up benchmark also records steady-state samples. Raw timing files in test-results are transfer-distinct-before.txt, transfer-distinct-after.txt and transfer-distinct-steady.txt.
