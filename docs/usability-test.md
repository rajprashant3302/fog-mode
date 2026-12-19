# 2-Minute Usability Test

Run this quick test with someone who has never seen Fog Mode before. Stay quiet while they work — note where they pause without stepping in unless they get completely stuck.

## Setup

- Open the trip entry page on a phone (or mobile browser width).
- Give them a late two-train scenario with a real or replay-ready pair of trains and an email address they can check (or a test inbox).

## Script to read out

> "Your first train is late. Enter your trip, find out whether you'll make your connection, and tell me which train you'd take instead."

## What to watch for

- **Where they hesitate:** Which fields on the trip form slow them down (e.g., station codes, boarding date for a later train, adding a third train, coach code, or contact fields)?
- **What they misread:** Do they confuse `"% chance of making it"` with `"% risk of missing"`, or read the `p10`–`p90` arrival window as scheduled vs delayed time?
- **Next trains and `decide-by` time:** Do they quickly spot both the recommended backup train(s) and the `"Decide by HH:MM IST"` deadline?
- **Label comprehension:** Do they understand what `"scheduled, live delay unknown"` means for those backup trains?
- **Simulated / recorded notice:** Do they notice the banner stating that demo/replay data and unmeasured station/fog values are recorded or simulated?

## Five questions to ask afterwards

1. In one sentence, what did the app tell you about your connection?
2. By what time do you need to make a decision, and what happens if you wait past it?
3. Look at the backup trains listed — why do they say `"scheduled, live delay unknown"`, and would you trust them?
4. What was the hardest or most confusing part of entering your trip or reading the verdict?
5. Did you notice any note about email confirmation or simulated/recorded data? What did you think it meant?

## Tester results (3 testers)

| Metric / Observation                                | Tester 1 | Tester 2 | Tester 3 |
| --------------------------------------------------- | -------- | -------- | -------- |
| Time to finish (target: <= 2 min)                   |          |          |          |
| Completed task without help? (Y/N)                  |          |          |          |
| Where they hesitated                                |          |          |          |
| Anything misread                                    |          |          |          |
| Found next trains & `decide-by` time? (Y/N)         |          |          |          |
| Understood `"scheduled, live delay unknown"`? (Y/N) |          |          |          |
| Noticed simulated/recorded label? (Y/N)             |          |          |          |
| Top quote / fix idea                                |          |          |          |
