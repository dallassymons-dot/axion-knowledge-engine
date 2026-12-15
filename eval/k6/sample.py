"""Run a local benchmark and sample process-tree resident memory on Linux."""
import json
import resource
from pathlib import Path
import subprocess
import sys
import time


def processes():
    rows = {}
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal():
            continue
        try:
            stats = (proc / "status").read_text().splitlines()
            parent = int(next(row.split()[1] for row in stats if row.startswith("PPid:")))
            rss = next((int(row.split()[1]) for row in stats if row.startswith("VmRSS:")), 0)
            rows[int(proc.name)] = (parent, rss, (proc / "comm").read_text().strip())
        except (OSError, StopIteration):
            continue
    return rows


def sample(root):
    rows = processes()
    descendants = {root}
    pending = [root]
    for parent in pending:
        for pid, (owner, _, _) in rows.items():
            if owner == parent and pid not in descendants:
                descendants.add(pid)
                pending.append(pid)
    combined = sum(rows[pid][1] for pid in descendants if pid in rows)
    children = sum(rows[pid][1] for pid in descendants if pid in rows and rows[pid][2] == "tesseract")
    return combined, children


with subprocess.Popen(sys.argv[1:], stdout=subprocess.PIPE) as process:
    peak, ocr = 0, 0
    while process.poll() is None:
        combined, children = sample(process.pid)
        peak, ocr = max(peak, combined), max(ocr, children)
        time.sleep(0.02)
    output = process.communicate()[0]
    if process.returncode:
        sys.exit(process.returncode)
    result = json.loads(output)
    result["sampledProcessTreePeakMiB"] = round(peak / 1024, 2)
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    result["wholeProcessTreeCpuMs"] = round((usage.ru_utime + usage.ru_stime) * 1000, 2)
    result["sampledTesseractChildrenPeakMiB"] = round(ocr / 1024, 2)
    print(json.dumps(result, indent=2))
