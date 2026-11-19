#!/usr/bin/env python3
"""Prints the "What's new" block for a release: a readable list plus a hidden JSON copy the apps read.
Each change is a non-merge commit on main; its build number is commit-count + 20 (same as the app version 4.0.N).
Start a commit subject with "Internal:" to keep it out of the list; "Desktop:" lines only go to the desktop release
and "Android:" lines only to the APK release.  Usage: make-changes.py android|desktop"""
import json, re, subprocess, sys

def git(*a):
    return subprocess.check_output(['git', *a], text=True).strip()

PLATFORM = sys.argv[1] if len(sys.argv) > 1 else 'android'
OTHER = re.compile(r'^desktop' if PLATFORM == 'android' else r'^(android|apk)', re.I)
SKIP = re.compile(r'^(merge|internal:|readme|ci:|build:)|workflow|\bci\b|bash so the version', re.I)
rows = []
for line in git('log', '-80', '--no-merges', '--pretty=%H%x09%s').splitlines():
    sha, _, subj = line.partition('\t')
    subj = subj.strip().rstrip('.')
    if not subj or SKIP.search(subj) or OTHER.search(subj):
        continue
    build = int(git('rev-list', '--count', sha)) + 20
    rows.append({'b': build, 't': (subj[:117] + '...') if len(subj) > 120 else subj})
    if len(rows) >= 40:
        break

out = ["What's new"]
for r in rows[:8]:
    out.append(f"- {r['t']}")
out.append('')
out.append('<!--SOTTO_CHANGES:' + json.dumps(rows, ensure_ascii=False).replace('--', '- -') + '-->')
sys.stdout.write('\n'.join(out) + '\n')
