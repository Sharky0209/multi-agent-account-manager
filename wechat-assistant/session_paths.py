"""Resolve the same two session directories as the desktop listener, for local IPC only."""
import json
import sys
import desktop_snapshot as ds
from multi_account_reader import account_db_storage_path

if __name__=="__main__" and sys.argv[1:]==["--stdio"]:
    _,accounts=ds.bindings()
    roots=[account_db_storage_path(a)/"session" for a in accounts.values()]
    if len(roots)!=2 or not all(p.is_dir() for p in roots):
        raise SystemExit(2)
    print(json.dumps([str(p) for p in roots]))
