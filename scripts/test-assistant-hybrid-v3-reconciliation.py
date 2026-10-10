"""Comparator regression tests: no Docker, database, environment secrets or API."""
import copy
import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location('reconcile',Path(__file__).with_name('reconcile-assistant-hybrid-v3-schema.py'))
reconcile=importlib.util.module_from_spec(spec);spec.loader.exec_module(reconcile)

def fixture():
    return {
      'schemas':[{'name':'private','owner':'postgres','acl':None}],
      'defaultAcls':[{'role':'postgres','schema':None,'type':'f','acl':'{postgres=X/postgres}'}],
      'relations':[{'schema':'public','name':'events','rls':True,'forceRls':False,'acl':'{authenticated=r/postgres}'}],
      'columns':[{'schema':'public','table':'events','name':'confidence','type':'numeric(5,4)','notNull':False}],
      'constraints':[{'schema':'public','table':'events','name':'events_pkey','definition':'PRIMARY KEY (id)'}],
      'indexes':[{'schema':'public','table':'events','name':'events_pkey','valid':True}],
      'sequences':[{'schema':'public','name':'counter','max':'9223372036854775807','ownedBy':{'schema':'public','table':'events','column':'id','dependencyType':'a'}}],
      'enums':[{'schema':'public','name':'event_type','labels':['delivery','person_entry']}],
      'policies':[{'schema':'public','table':'events','name':'member','roles':['authenticated'],'permissive':False,'using':'is_org_member(organization_id)'}],
      'triggers':[{'schema':'public','table':'events','name':'headline','enabled':'O','definition':'BEFORE UPDATE OF analyzed_payload, tags'}],
      'functions':[{'schema':'private','name':'member','args':'p_org uuid','definer':True,'owner':'postgres','config':['search_path=""'],'definitionHash':'synthetic'}],
    }

class ReconciliationTests(unittest.TestCase):
    def test_identical_catalog_passes_with_global_acl(self):
        result=reconcile.compare(fixture(),fixture());reconcile.ensure_equivalent(result)
        self.assertEqual(len(result),11)
        self.assertTrue(all(not item['differences'] for item in result.values()))

    def test_missing_extra_and_changed_objects_block_every_category(self):
        for category in fixture():
            for mode in ['missing','extra','changed']:
                with self.subTest(category=category,mode=mode):
                    remote=fixture();local=copy.deepcopy(remote)
                    if mode=='missing':local[category]=[]
                    elif mode=='extra':remote[category]=[]
                    else:local[category][0]['untrustedMutation']='different'
                    result=reconcile.compare(remote,local)
                    self.assertTrue(result[category]['differences'])
                    with self.assertRaisesRegex(ValueError,'catalog mismatch'):reconcile.ensure_equivalent(result)

    def test_security_and_sequence_changes_block(self):
        changes=[('relations','rls',False),('relations','acl','{authenticated=arwd/postgres}'),
          ('functions','definer',False),('functions','owner','other'),('functions','config',['search_path=public']),
          ('policies','permissive',True),('policies','roles',['public']),('policies','using','true'),
          ('sequences','max','9223372036854776000'),('sequences','ownedBy',None)]
        for category,key,value in changes:
            with self.subTest(category=category,key=key):
                remote=fixture();local=copy.deepcopy(remote);local[category][0][key]=value
                with self.assertRaises(ValueError):reconcile.ensure_equivalent(reconcile.compare(remote,local))

    def test_default_acl_global_and_schema_names_sort_safely(self):
        remote=fixture();local=copy.deepcopy(remote)
        local['defaultAcls'].append({'role':'postgres','schema':'public','type':'f','acl':None})
        with self.assertRaises(ValueError):reconcile.ensure_equivalent(reconcile.compare(remote,local))

    def test_acl_grant_options_and_public_role(self):
        self.assertEqual(reconcile.parse_acl('{=X/postgres,authenticated=r*w/postgres}'),
          [('public',[('X',False)]),('authenticated',[('r',True),('w',False)])])
        self.assertEqual(reconcile.parse_acl(None),[])

if __name__=='__main__':unittest.main()
