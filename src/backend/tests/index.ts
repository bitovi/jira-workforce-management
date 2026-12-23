import type { LiveTest, TestPart } from '../runner';
import { ROLES } from '../types';
import { test01, test01Main } from './test01';
import { test02, test02Main } from './test02';
import { test03, test03Main } from './test03';
import { test04, test04Main } from './test04';
import { test05, test05Main } from './test05';
import { test06 } from './test06';
import { test07 } from './test07';
import { test08 } from './test08';
import { test09 } from './test09';
import { test10 } from './test10';
import { test11 } from './test11';
import { test13 } from './test13';

/** Test 12 reruns tests 1 to 5 on a second site, signed in as that site's admin. */
const rerun = (n: string, part: TestPart): TestPart => ({ ...part, key: `test ${n}`, title: `Rerun test ${n}: ${part.title}`, roles: ROLES });

export const test12: LiveTest = {
  id: '12',
  question: 'Does it work for another organization?',
  signedInAs: 'Admin of site 2',
  mustPass: 'Yes, for Marketplace',
  parts: [
    rerun('1', test01Main),
    rerun('2', test02Main),
    rerun('3', test03Main),
    rerun('4', test04Main),
    rerun('5', test05Main),
  ],
};

export const LIVE_TESTS: LiveTest[] = [test01, test02, test03, test04, test05, test06, test07, test08, test09, test10, test11, test12, test13];

export function findPart(testId: string, partKey: string): { test: LiveTest; part: TestPart } {
  const test = LIVE_TESTS.find((t) => t.id === testId);
  const part = test?.parts.find((p) => p.key === partKey);
  if (!test || !part) throw new Error(`Unknown test ${testId} part ${partKey}`);
  return { test, part };
}
