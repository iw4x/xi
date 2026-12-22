import {
  describe,
  expect,
  test,
} from "vitest";

import {
  friendly_name,
  machine_id,
} from "../../../../vendor/steam-session/src/machine";

describe ("machine", () =>
{
  test ("makes the machine id that upstream makes", () =>
  {
    expect (Buffer.from (machine_id ("soap_mactavish")).toString ("hex"))
      .toBe ("004d6573736167654f626a656374000142423300323535323863303336" +
             "383466383536316630373761343739646531393630373635393135633964" +
             "660001464632003864616565663563626361646133373730373538373532" +
             "633736386334346238306261616135346200013342330063633261343861" +
             "666262363465306561323334336264663438643166646134363238366634" +
             "626462000808");
  });

  test ("names the machine from its host name", () =>
  {
    expect (friendly_name ("soap-pc")).toBe ("DESKTOP-BPCGXTY");
  });
});
