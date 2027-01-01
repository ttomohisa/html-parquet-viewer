"""Generate synthetic, non-sensitive Parquet fixtures only during CI.

All data is deterministic and stays in the runner. No fixtures are shipped in
the standalone HTML, and no local user file is used.
"""
from pathlib import Path
import pyarrow as pa
import pyarrow.parquet as pq

out = Path(__file__).resolve().parent / "generated-fixtures"
out.mkdir(exist_ok=True)

count = 123
columns = {
    "id": pa.array([i - 61 for i in range(count)], type=pa.int64()),
    "name": pa.array([f"item-{i:03d}" if i % 5 else f"東京-{i:03d}" for i in range(count)], type=pa.string()),
    "amount": pa.array([i / 4 - 10.5 for i in range(count)], type=pa.float64()),
    "active": pa.array([i % 2 == 0 for i in range(count)], type=pa.bool_()),
    "notes": pa.array([None if i % 7 == 0 else f"quote,\"line\n{i}\"" for i in range(count)], type=pa.string()),
    "payload": pa.array([bytes([i % 256, 0, 255]) for i in range(count)], type=pa.binary()),
    "nullable": pa.array([None if i % 11 == 0 else i * 2 for i in range(count)], type=pa.int32()),
}
table = pa.table(columns)
matrix = [
    ("NONE", "1.0", True),
    ("SNAPPY", "1.0", True),
    ("GZIP", "2.0", False),
    ("BROTLI", "1.0", True),
    ("ZSTD", "2.0", True),
    ("LZ4", "1.0", False),
]
for codec, page_version, dictionary in matrix:
    dest = out / f"{codec.lower()}.parquet"
    pq.write_table(
        table, dest, compression=codec, version="2.6",
        data_page_version=page_version, row_group_size=17, use_dictionary=dictionary,
    )
    opened = pq.ParquetFile(dest)
    assert opened.metadata.num_rows == count
    assert opened.metadata.num_row_groups == 8
    print(f"{codec}: {dest.stat().st_size} bytes, page v{page_version}, {opened.metadata.num_row_groups} groups")

# Close values deliberately collide if decoded through Number or JavaScript Date.
from decimal import Decimal

precision_table = pa.table({
    "id": pa.array([3, 2, 1], type=pa.int64()),
    "payload": pa.array([{"id": s} for s in ["three", "two", "one"]]),
    "amount": pa.array([Decimal(v) for v in ["90071992547409.93", "90071992547409.92", "-0.01"]],
                       type=pa.decimal128(20, 2)),
    "stamp": pa.array([123457, 123456, -1], type=pa.timestamp("us", tz="UTC")),
    "local_stamp": pa.array([123457, 123456, -1], type=pa.timestamp("ns")),
})
pq.write_table(precision_table, out / "precision.parquet", row_group_size=2)
old_table = precision_table.drop(["payload", "local_stamp"]).set_column(
    2, "stamp", pa.array([123, 123, -1], type=pa.timestamp("ms", tz="UTC")))
pq.write_table(old_table, out / "older-schema.parquet", write_statistics=False)

# Raw IEEE half-precision 1.5 (0x3e00) avoids a NumPy test dependency.
count = 250
half = pa.Array.from_buffers(pa.float16(), count, [None, pa.py_buffer(b"\x00\x3e" * count)])
review = pa.table({
    "10": range(count),
    "2": range(count),
    "samples": pa.array([[1., float("nan"), float("inf"), float("-inf"), None]] * count,
                        type=pa.list_(pa.float64())),
    "half": half,
    "blob": [bytes(range(40))] * count,
})
pq.write_table(review, out / "review-base.parquet")
pq.write_table(review.select(["2", "10", "samples", "half", "blob"]), out / "review-reordered.parquet")

# Enough file metadata to overflow the table, plus untrusted CSV headers and cells.
export = pa.table({
    "=header": ["=1+1", "+1+1", "@SUM(A1)", "-1+1"],
    "number": [-128, -1, 0, 1],
    "time_ns": pa.array([86399999999999, 1, 0, None], type=pa.time64("ns")),
}, metadata={f"key-{i}": f"value-{i}" for i in range(64)})
pq.write_table(export, out / "export.parquet")
