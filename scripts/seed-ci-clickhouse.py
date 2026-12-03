#!/usr/bin/env python3
"""Create ClickStack's OTel tables in the CI ClickHouse without building the collector.

The API integration tests clear these tables, so they must exist. Normally the
otel-collector service migrates them, which needs a slow image build; this applies
the same seed SQL directly. Usage (credentials from packages/api/.env.test):

    python3 scripts/seed-ci-clickhouse.py <user> <password>
"""
import base64
import glob
import re
import sys
import urllib.request

U, P, H = sys.argv[1],sys.argv[2],"http://127.0.0.1:18123/"
auth=base64.b64encode(f"{U}:{P}".encode()).decode()
ok = bad = 0
for f in sorted(glob.glob("docker/otel-collector/schema/seed/*.sql")):
    if "compat" in f: continue
    t=open(f).read().split("-- +goose Down")[0].replace("-- +goose Up","")
    t=t.replace("${DATABASE}","default")
    for k in ("LOGS","METRICS","SESSIONS","TRACES"): t=t.replace("${%s_TTL}"%k,"INTERVAL 30 DAY")
    t=re.sub(r"^--.*$","",t,flags=re.M)
    for stmt in [s.strip() for s in t.split(";\n") if s.strip().rstrip(";")]:
        stmt=stmt.rstrip(";")
        if stmt.upper().startswith("CREATE DATABASE"): continue
        req=urllib.request.Request(H+"?allow_experimental_json_type=1&allow_experimental_full_text_index=1&allow_experimental_inverted_index=1&enable_json_type=1",data=stmt.encode(),headers={"Authorization":"Basic "+auth})
        try: urllib.request.urlopen(req,timeout=30).read(); ok+=1
        except Exception as e:
            bad+=1; print("FAIL",f.split("/")[-1],getattr(e,"read",lambda:b"")().decode()[:140].replace("\n"," "))
print("ok",ok,"bad",bad)
