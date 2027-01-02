"""Host tests for the physical capture bookkeeping only (no device)."""
import unittest
from hx64_campaign import extend_profile_snapshot, parse_profile_logcat
from test_hx64_campaign import STEP, SUMMARY
class SnapshotTests(unittest.TestCase):
 def test_equal_events_preserved(self):
  a=extend_profile_snapshot([],STEP)
  b=extend_profile_snapshot(a,STEP+"\n"+STEP+"\n"+SUMMARY)
  self.assertEqual(len(b),4)
  self.assertEqual(len(parse_profile_logcat("\n".join(b), dedup_identical=False)["steps"]),2)
  self.assertEqual(len(parse_profile_logcat("\n".join(b))["steps"]),1)
 def test_rotation_and_reorder_rejected(self):
  a=extend_profile_snapshot([],STEP+"\n"+STEP.replace("#3","#4"))
  for b in [STEP.replace("#3","#4"), STEP.replace("#3","#4")+"\n"+STEP, STEP+"\n"+STEP.replace("miss=12","miss=10")]:
   with self.assertRaisesRegex(ValueError,"lost or reordered"):extend_profile_snapshot(a,b)
 def test_same_snapshot_and_other_tags(self):
  a=extend_profile_snapshot([],STEP)
  self.assertEqual(extend_profile_snapshot(a,"ignored\n"+STEP),a)
  self.assertEqual(extend_profile_snapshot(a,STEP+"\n"+SUMMARY)[0], STEP)
if __name__=="__main__":unittest.main()
