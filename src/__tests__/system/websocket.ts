import { MamoriService } from "../../api";
import { noThrow, ignoreError } from "../../utils";
import { assert } from "console";
import {
  adminLogin,
  createGranteeUser,
  deleteGranteeUser,
  loginAs,
  testbatch,
} from "../../__utility__/access-manage-test-helper";

describe("mamori catalog tests", () => {
  let api: MamoriService;
  let apiAsAPIUser: MamoriService;
  let grantee = "t_user_websocket" + testbatch;
  let granteepw = "J{J'vpKs!$nW6(6A,4!@34#12_vdQ'}D" + testbatch;
  //jest.setTimeout(30000);

  beforeAll(async () => {
    api = await adminLogin();
    await createGranteeUser(api, grantee, granteepw);
    apiAsAPIUser = await loginAs(grantee, granteepw);
  });

  afterAll(async () => {
    if (apiAsAPIUser) {
      await ignoreError(apiAsAPIUser.logout());
    }

    if (api) {
      await deleteGranteeUser(api, grantee);
      await api.logout();
    }
  });

  test("catalog via ws 01", async () => {
    //Select from the connection log
    let sql =
      "select * from SYS.CONNECTIONS where login_username !='" +
      grantee +
      "' limit 10";

    let r = await noThrow(api.select(sql));
    expect(r.length).toBeGreaterThan(0);
  });
});
