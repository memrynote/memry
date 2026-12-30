# GitHub stars

[Production dashboard](https://us.posthog.com/project/412311/dashboard/2580635)

Deploy the sync server before releasing desktop. Older servers reject telemetry batches with unknown event names. The campaign uses the existing telemetry settings. No GitHub sign-in or identity join.

- `github_star_snapshot.stars` samples the public, cached GitHub total when the site loads it. No visits means no sample. The first period has no baseline. Changes are net, including unstars and stars from outside this campaign.
- `github_star` groups anonymous browser or installation IDs by source and action. A click opens GitHub. Only a separate user statement counts as reported. Neither is proof. Help and settings links record clicks only. Ratios compare unique IDs within the selected window, not matched cohorts.
- A download click is not an installation. Net change per 100 clicks is a trend, not attribution. GitHub does not expose native README star clicks. The optional “Why stars help” README link measures visitors who choose to visit the site instead.
- Check the links after deployment. The About section attributes only the listed channels. Never append user IDs. Use the email only with opted-in recipients and retain the mailing system's unsubscribe footer. These drafts do not send anything.

## Week-one email

Subject: A small favor from Kaan

How did your first week with MemryNote go? If it helped you keep track of your work, would you give it a star on GitHub? It helps other people find a place to keep notes on their own devices.

[Support MemryNote](https://memrynote.com/about?star=email#star)

Kaan

## Discord

If MemryNote is part of your day, would you [give it a star on GitHub](https://memrynote.com/about?star=discord#star)? Thanks for helping other people find this project.

## Release notes

If this update helped you, [star MemryNote on GitHub](https://memrynote.com/about?star=release#star) to help more people discover it.

## Feedback reply

I'm glad that helped. If you want to support the project, [a GitHub star](https://memrynote.com/about?star=feedback#star) helps others find it.

## Dashboard definitions

### GitHub · Günlük toplam ve net değişim

```sql
SELECT day,
  total,
  total - lagInFrame(toNullable(total),1,NULL) OVER (ORDER BY day ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS net_since_previous_sample
FROM (SELECT toDate(timestamp) AS day,
  argMax(toInt64OrNull(toString(properties.stars)),timestamp) AS total
FROM events WHERE event='github_star_snapshot' AND {filters} AND properties.environment='production' GROUP BY day) ORDER BY day DESC LIMIT 5000
```

### GitHub · Haftalık net ve 100 indirme tıklaması başına net

```sql
SELECT week,
  total,
  net,
  downloads,
  round(net*100/nullIf(downloads,0),2) AS net_per_100_clicks
FROM (SELECT toStartOfWeek(timestamp,1) AS week,
  argMaxIf(toInt64OrNull(toString(properties.stars)),timestamp,event='github_star_snapshot') AS total,
  total - lagInFrame(toNullable(total),1,NULL) OVER (ORDER BY week ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS net,
  countIf(event='landing_download_click') AS downloads
FROM events WHERE event IN ('github_star_snapshot','landing_download_click') AND {filters} AND properties.environment='production' GROUP BY week HAVING countIf(event='github_star_snapshot')>0) ORDER BY week DESC LIMIT 1000
```

### Yıldız · Kanal bazında tekil tarayıcı ve kurulumlar

```sql
SELECT if(startsWith(properties.source,'desktop_'),'Desktop','Web') AS channel,
  uniqExactIf(distinct_id,
  properties.action='shown') AS exposed,
  uniqExactIf(distinct_id,
  properties.action='clicked') AS clicked,
  uniqExactIf(distinct_id,
  properties.action='reported') AS self_reported,
  uniqExactIf(distinct_id,
  properties.action='already') AS previously_starred,
  uniqExactIf(distinct_id,
  properties.action='later') AS deferred,
  uniqExactIf(distinct_id,
  properties.action='dismissed') AS dismissed
FROM events WHERE event='github_star' AND {filters} AND properties.environment='production' GROUP BY channel LIMIT 10
```

### Yıldız · Adımlar ve beyanlar (tekil)

```sql
SELECT properties.source AS step,
  uniqExactIf(distinct_id,
  properties.action='shown') AS exposed,
  uniqExactIf(distinct_id,
  properties.action='clicked') AS clicked,
  uniqExactIf(distinct_id,
  properties.action='reported') AS self_reported,
  uniqExactIf(distinct_id,
  properties.action='already') AS previously_starred,
  uniqExactIf(distinct_id,
  properties.action='later') AS deferred,
  uniqExactIf(distinct_id,
  properties.action='dismissed') AS dismissed,
  round(clicked*100/nullIf(exposed,0),1) AS click_pct,
  round(dismissed*100/nullIf(exposed,0),1) AS dismiss_pct
FROM events WHERE event='github_star' AND {filters} AND properties.environment='production' GROUP BY step ORDER BY clicked DESC LIMIT 100
```

### Yıldız · Günlük hedef kitle (tekil)

```sql
SELECT toDate(timestamp) AS day,
  uniqExactIf(distinct_id,
  properties.action='shown') AS exposed,
  uniqExactIf(distinct_id,
  properties.action='clicked') AS clicked,
  uniqExactIf(distinct_id,
  properties.action='reported') AS self_reported,
  uniqExactIf(distinct_id,
  properties.action='already') AS previously_starred,
  uniqExactIf(distinct_id,
  properties.action='later') AS deferred,
  uniqExactIf(distinct_id,
  properties.action='dismissed') AS dismissed
FROM events WHERE event='github_star' AND {filters} AND properties.environment='production' GROUP BY day ORDER BY day DESC LIMIT 5000
```
