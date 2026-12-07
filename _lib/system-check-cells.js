// _lib/system-check-cells.js
// SYSTEM-CHECK-CELLS (Jerry, Dec 6): the I9 chart cells whose predicted thread-out is under 0.5 mm get the line "check thread-out on first build".
// Predicted thread-out = I9 chart length - L_geo - 1.9 (L_geo from I9's hub numbers, spoke offset 0, rim offset 0, chart ERD; 1.9 = the constant measured on the four
// sides of order #1466, range 1.60 to 2.24). Source: agent-prompts/data/i9_system_allowance/flagged_cells.csv (AGENT_BACKEND1_SYSTEM_ALLOWANCE_CHECK_REPORT.md).
// Key: <rim part number>|<hub label in the chart>|<column>, where column 'first' = the chart's "drive side" column (the HIGH-tension side: drive on a rear, rotor on a front)
// and 'second' = the other column. The value is the predicted thread-out in mm (informational). The flag says "measure the first wheel", not "the length is wrong".
// Edit this list when I9 answers or a wheel has been measured.
export const CHECK_THREAD_OUT_CELLS = {
  'TR255|H2 28h|first': 0.5,
  'TR255|H2 28h|second': 0.04,
  'TR250|H2 32h|first': -0.35,
  'TR250|H2 32h|second': -0.53,
  'TR257|H2 28h|first': 0.5,
  'TR257|H2 28h|second': 0.04,
  'TR241|H2 32h|first': -0.35,
  'TR241|H2 32h|second': -0.53,
  'TR309|H2 32h|second': -0.34,
  'TR304|H2 32h|first': -0.15,
  'TR308|H2 32h|second': 0.48,
  'TR307|H2 32h|first': -0.15,
  'TR333|H2 32h|second': 0.48,
  'TR331|H2 32h|first': -0.15,
  'TR317|H2 32h|second': 0.39,
  'TR253|SM/G|first': 0.15,
  'TR401|SM/G|first': -0.08,
  'TR402|SM/G|first': -0.62,
  'TR401|SM/G|second': -1.61,
  'TR402|SM/G|second': -2.17,
  'TR403|SM/G|second': 0.22
};
export const CHECK_THREAD_OUT_TEXT = 'check thread-out on first build';
export function checkCellKey(partNumber, hub, column) { return `${partNumber}|${hub}|${column}`; }
export function isCheckCell(partNumber, hub, column) { return Object.prototype.hasOwnProperty.call(CHECK_THREAD_OUT_CELLS, checkCellKey(partNumber, hub, column)); }
