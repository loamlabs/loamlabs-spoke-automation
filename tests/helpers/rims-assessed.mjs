// Older tests use made-up rims with no custom.double_square_status. Import this to treat them as assessed (OK), so those tests keep checking what they were written for.
// The real rule (blank = CHECK) is tested in tests/double-square.test.js, which does not import this.
import { testSettings } from '../../_lib/double-square.js';

testSettings.blankMeansOk = true;
