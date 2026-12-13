"""Export the historical research cohort. Requires duckdb and the two pinned Parquet files."""
import argparse
import hashlib
import json
from pathlib import Path
import duckdb

SOURCE = "13bec2bf3089d56d50c35e602616d1b993bb37f5"
parser = argparse.ArgumentParser()
parser.add_argument("data", type=Path)
args = parser.parse_args()
db = duckdb.connect()
db.execute("SET TimeZone='UTC'")
for table, filename in [("migrations", "migrations.parquet"), ("snapshots", "postgard_snapshots.parquet")]:
    expected = {"migrations": "ef5d5141fd94acbcd121bed50e39e525cf7777d25338fc9852a67fd8a085105d",
                "snapshots": "34a63b8333a41b3cc84d05461febe725cf37842fa0e21d6ea00472dcdcfa1e72"}
    path = args.data / filename
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != expected[table]:
            raise ValueError(f"{filename} does not match source revision {SOURCE}")
    db.read_parquet(str(path)).create_view(table)
rows = db.sql("""
WITH sample AS (
 SELECT s.*, m.migrated_at, epoch(snapshot_time)-epoch(m.migrated_at) age
 FROM snapshots s JOIN migrations m ON s.mint=m.mint AND s.pair_address=m.pool_address
 WHERE dex_id='pumpswap' AND incomplete_data=false AND m.migrated_at >= '2026-06-23'
 AND m.migrated_at < '2026-07-13' AND CAST(m.migrated_at AS DATE) NOT IN ('2026-07-02','2026-07-03','2026-07-06')
), entry AS (
 SELECT * FROM sample WHERE age BETWEEN 300 AND 360
 QUALIFY row_number() OVER(PARTITION BY mint ORDER BY snapshot_time)=1
), eligible AS (
 SELECT * FROM entry WHERE market_cap_usd > 0 AND market_cap_usd < 1000000 AND fdv_usd > 0
 AND isfinite(fdv_usd) AND isfinite(liquidity_usd) AND isfinite(volume_5m) AND isfinite(price_change_5m)
 AND buys_5m >= 0 AND sells_5m >= 0 AND liquidity_usd >= 0 AND volume_5m >= 0
 AND (snapshot_time < TIMESTAMPTZ '2026-07-02' - INTERVAL 24 HOUR OR snapshot_time >= '2026-07-04')
 AND (snapshot_time + INTERVAL 24 HOUR < '2026-07-07' OR snapshot_time >= '2026-07-07')
), path AS (
 SELECT e.mint,s.snapshot_time,epoch(s.snapshot_time)-epoch(e.snapshot_time) t,s.market_cap_usd cap,
 epoch(s.snapshot_time)-epoch(lag(s.snapshot_time,1,e.snapshot_time) OVER(PARTITION BY e.mint ORDER BY s.snapshot_time)) gap
 FROM eligible e JOIN sample s ON e.mint=s.mint
 AND s.snapshot_time > e.snapshot_time AND s.snapshot_time <= e.snapshot_time + INTERVAL 24 HOUR
 WHERE s.market_cap_usd > 0 AND isfinite(s.market_cap_usd)
), outcomes AS (
 SELECT mint,max(cap) peak,max(t) coverage,max(gap) maxgap FROM path GROUP BY mint
)
SELECT e.mint,cast(floor(epoch(e.snapshot_time)) AS BIGINT) at_s,e.fdv_usd,e.liquidity_usd,e.volume_5m,e.price_change_5m,
 e.buys_5m,e.sells_5m,e.market_cap_usd,CASE WHEN o.peak >= 1000000 THEN 'hit'
 WHEN o.coverage >= 23*3600 AND o.maxgap <= 3600 THEN 'miss' ELSE 'unknown' END outcome
FROM eligible e LEFT JOIN outcomes o USING(mint) ORDER BY at_s,e.mint
""").fetchall()
if not rows:
    raise RuntimeError("No eligible rows")
out = Path(__file__).resolve().parents[1] / "lib/proof/bond-backtest.json"
out.write_text(json.dumps({"source": SOURCE, "rows": rows}, allow_nan=False, separators=(",", ":")) + "\n")
print(f"{len(rows)} historical entry snapshots")

# One fixed decision rule and the same entry clock for both arms. Non-overlapping
# five-minute trade-count windows prevent counting the same activity twice.
persistence = db.sql("""
WITH sample AS (
 SELECT s.*,epoch(s.snapshot_time)-epoch(m.migrated_at) age
 FROM snapshots s JOIN migrations m ON m.mint=s.mint AND m.pool_address=s.pair_address
 WHERE dex_id='pumpswap' AND s.snapshot_time>=m.migrated_at
), five AS (
 SELECT * FROM sample WHERE incomplete_data=false AND age BETWEEN 300 AND 360
 QUALIFY row_number() OVER(PARTITION BY mint ORDER BY snapshot_time)=1
), ten AS (
 SELECT s.*, f.snapshot_time five_at FROM sample s JOIN five f USING(mint)
 WHERE s.incomplete_data=false AND s.age BETWEEN 600 AND 720
 AND s.snapshot_time>=f.snapshot_time + INTERVAL 5 MINUTE
 QUALIFY row_number() OVER(PARTITION BY s.mint ORDER BY s.snapshot_time)=1
), eligible AS (
 SELECT t.* FROM ten t
 WHERE market_cap_usd>0 AND isfinite(market_cap_usd) AND buys_5m>=0 AND sells_5m>=0
 AND NOT EXISTS (SELECT 1 FROM sample p WHERE p.mint=t.mint AND p.snapshot_time<=t.snapshot_time
   AND isfinite(p.market_cap_usd) AND p.market_cap_usd>=1000000)
 AND (t.snapshot_time + INTERVAL 24 HOUR < '2026-07-02' OR t.snapshot_time >= '2026-07-04')
 AND (t.snapshot_time + INTERVAL 24 HOUR < '2026-07-07' OR t.snapshot_time >= '2026-07-07')
), path AS (
 SELECT e.mint,s.market_cap_usd cap,epoch(s.snapshot_time)-epoch(e.snapshot_time) age,
 epoch(s.snapshot_time)-epoch(lag(s.snapshot_time,1,e.snapshot_time) OVER(PARTITION BY e.mint ORDER BY s.snapshot_time)) gap
 FROM eligible e JOIN sample s ON s.mint=e.mint AND s.snapshot_time>e.snapshot_time
 AND s.snapshot_time<=e.snapshot_time + INTERVAL 24 HOUR
 WHERE s.incomplete_data=false AND s.market_cap_usd>0 AND isfinite(s.market_cap_usd)
), outcomes AS (
 SELECT mint,max(cap) peak,max(age) coverage,max(gap) gap FROM path GROUP BY mint
)
SELECT f.mint,cast(floor(epoch(f.snapshot_time)) AS BIGINT),f.fdv_usd,f.liquidity_usd,
 f.volume_5m,f.price_change_5m,f.buys_5m,f.sells_5m,f.market_cap_usd,
 CASE WHEN o.peak>=1000000 THEN 'hit' WHEN o.coverage>=82800 AND o.gap<=3600 THEN 'miss' ELSE 'unknown' END,
 e.buys_5m,e.sells_5m,cast(floor(epoch(e.snapshot_time)) AS BIGINT)
FROM eligible e JOIN five f USING(mint) LEFT JOIN outcomes o USING(mint)
WHERE f.market_cap_usd>0 AND f.fdv_usd>0 AND isfinite(f.fdv_usd) AND isfinite(f.liquidity_usd)
 AND isfinite(f.volume_5m) AND f.volume_5m>=0 AND isfinite(f.price_change_5m) AND f.buys_5m>=0 AND f.sells_5m>=0
ORDER BY e.snapshot_time,f.mint
""").fetchall()
out.with_name("bond-persistence.json").write_text(json.dumps(persistence, allow_nan=False, separators=(",", ":")) + "\n")
