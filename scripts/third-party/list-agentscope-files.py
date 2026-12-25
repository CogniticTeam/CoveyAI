#!/usr/bin/env python3
"""Lists which Desktop interface files still come from the AgentScope web UI, for docs/third-party/agentscope-files.md.

Usage: list-agentscope-files.py <agentscope checkout> [commit]
"""
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OURS = 'packages/desktop/frontend'
UPSTREAM = 'examples/web_ui/frontend'
checkout = sys.argv[1]
commit = sys.argv[2] if len(sys.argv) > 2 else '0b2c47a63430c5c72a28d1f3a09007ab27312e7b'


def tree(repo, revision, prefix):
    out = subprocess.run(['git', '-C', str(repo), 'ls-tree', '-r', revision, prefix], check=True, capture_output=True, text=True).stdout
    return {line.split('\t')[1][len(prefix) + 1:]: line.split()[2] for line in out.splitlines()}


upstream, ours = tree(checkout, commit, UPSTREAM), tree(ROOT, 'HEAD', OURS)
shared = sorted(set(upstream) & set(ours))
unchanged = [name for name in shared if upstream[name] == ours[name]]
modified = [name for name in shared if upstream[name] != ours[name]]
lines = ['# Files from the AgentScope web UI', '',
         f'`{OURS}` started from `{UPSTREAM}` of [AgentScope](https://github.com/agentscope-ai/agentscope/tree/{commit}/{UPSTREAM}), Copyright 2024 Alibaba, Apache License 2.0. '
         'The license text is in `scripts/third-party/texts/agentscope.txt`.', '',
         'CogniticTeam changed the files under "Modified". Other files in the folder were added by CogniticTeam, though some of them contain code moved out of the original files.', '',
         'Regenerate with `python3 scripts/third-party/list-agentscope-files.py <agentscope checkout> > docs/third-party/agentscope-files.md`.', '',
         f'## Modified ({len(modified)})', '', *(f'- `{name}`' for name in modified), '',
         f'## Unchanged ({len(unchanged)})', '', *(f'- `{name}`' for name in unchanged)]
print('\n'.join(lines))
