"""Regression fixtures, not a physical profile."""
import json
import tempfile
import unittest
from pathlib import Path
from test_profile import ev
import schema
import compare
import flamegraph
class Regressions(unittest.TestCase):
 def test_candidate_minimum(self):
  base=[ev("MOE","work",0,1000000,span_id=i) for i in range(1,5)]
  candidate=[ev("MOE","work",0,3000000,span_id=1)]
  self.assertEqual(compare.compare_traces(base,candidate,min_count=3)["regressions"],[])
  r=compare.compare_traces(base,[],min_count=3)
  self.assertIsNone(r["spans"][0]["p95_delta_pct"])
 def test_id_collision_and_exclusive(self):
  parent=ev("MOE","p",0,100,span_id=1,pid=1,tid=1)
  other=ev("MOE","other",0,100,span_id=1,pid=2,tid=1)
  child=ev("MOE","child",10,40,span_id=2,parent_id=1,pid=1,tid=1)
  r=flamegraph.build_tree([parent,other,child])
  n=next(n for n in r if n["name"]=="p")
  self.assertEqual([x["name"] for x in n["children"]],["child"])
  self.assertEqual(n["self_ns"],60)
  self.assertEqual(sum(flamegraph._subtree_weight(x) for x in r),200)
 def test_ambiguous_id_and_overlap(self):
  p=ev("MOE","p",0,100,span_id=1)
  c=ev("MOE","c",1,70,span_id=2,parent_id=1)
  d=ev("MOE","d",2,60,span_id=3,parent_id=1)
  self.assertEqual(len(flamegraph.build_tree([p,c,d])),2)
  p2=dict(p,name="p2")
  self.assertEqual(len(flamegraph.build_tree([p,p2,c])),3)
 def test_roundtrip_provenance(self):
  with tempfile.TemporaryDirectory() as d:
   a=Path(d)/"a.jsonl"; b=Path(d)/"b.jsonl"; o=Path(d)/"out.json"
   a.write_text(json.dumps(ev("STORAGE","a",0,100,pid=3,tid=7,span_id=1,phase="io"))+"\n")
   b.write_text(json.dumps(ev("STORAGE","b",0,100,pid=3,tid=8,span_id=1,phase="io"))+"\n")
   rows,w=schema.read_jsonl([a,b]);self.assertFalse(w)
   schema.write_chrome(rows,o); new=schema.load_events(o)
   self.assertEqual([(x["pid"],x["tid"]) for x in new],[(3,7),(3,8)])
   self.assertNotEqual(new[0]["trace_source"],new[1]["trace_source"])
   rows=[x for x in json.loads(o.read_text()) if x["ph"]=="X"]
   self.assertNotEqual(rows[0]["tid"],rows[1]["tid"])
if __name__=="__main__":unittest.main()
