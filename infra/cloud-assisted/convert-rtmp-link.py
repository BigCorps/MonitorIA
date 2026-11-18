#!/usr/bin/env python3
"""Prepare a reversible inventory change from IP-pinned push to link-push.
No networking, firewall, runtime or camera changes. Dedicated DataVirtua only.
"""
import argparse,json,subprocess,sys
from pathlib import Path
from cloudctl import ROOT,atomic,checked_uuid,local_root,validate

def main(identity):
    local_root();checked_uuid(identity)
    current=validate(json.loads((ROOT/'inventory.json').read_text()))
    row=next((x for x in current['installations'] if x['installationId']==identity),None)
    if row is None:raise ValueError('unknown_installation')
    target='monitoria-cloud-'+identity+'.target'
    if subprocess.run(['systemctl','is-active','--quiet',target]).returncode==0:
        raise ValueError('stop_only_this_installation_before_migration')
    source=row['sources'][0]
    if source.get('ingestMode')!='push_rtmp' or source.get('protocol')!='rtmp':
        raise ValueError('requires_current_legacy_push_installation')
    revised=json.loads(json.dumps(current))
    record=next(x for x in revised['installations'] if x['installationId']==identity)
    record['sources'][0].pop('address')
    record['sources'][0]['ingestMode']='push_rtmp_link'
    validate(revised)
    dest=Path('/root/cloud-inventory.json')
    if dest.exists():
        pending=validate(json.loads(dest.read_text()))
        if pending!=current and pending!=revised:raise ValueError('pending_inventory_changes_require_review')
    backup=Path('/root/cloud-inventory-before-link-'+identity+'.json')
    if backup.exists() and json.loads(backup.read_text())!=current:
        raise ValueError('previous_backup_differs_requires_review')
    atomic(backup,json.dumps(current,sort_keys=True,indent=2)+'\n')
    atomic(dest,json.dumps(revised,sort_keys=True,indent=2)+'\n')
    print('Link-only inventory prepared, not applied. Installation, site, agent, volume and other tenants preserved.')

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--installation',required=True)
    args=parser.parse_args()
    try:main(args.installation)
    except (ValueError,OSError,KeyError,StopIteration):
        print('Conversion refused; confirm this tenant is stopped and review existing inventory. No service changed.',file=sys.stderr)
        sys.exit(1)
