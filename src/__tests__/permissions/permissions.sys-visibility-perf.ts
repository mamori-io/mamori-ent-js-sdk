/**
 * SYS visibility TVF stress tests (deep/wide role tree).
 *
 * Fixture (per family):
 * - depth D chain of roles (default 6)
 * - width W mid roles each granting the same leaf (default 20)
 * - leaf holds LIST (+ usage where needed) ON N resources (default 20)
 * - user gets chain_01 and all mid_* (no global LIST)
 *
 * Asserts bare SYS catalog + grid-shaped queries succeed via visibility TVFs
 * and return at least the fixture resources (no SOE / empty result).
 *
 * Env: VISPERF_DEPTH, VISPERF_WIDTH, VISPERF_RESOURCES,
 *      VISPERF_FAMILIES=ssh,ip,rdp,secrets,http
 */
import { MamoriService, io_utils, io_role, io_http_resource } from "../../api";
import {
  adminLogin,
  createGranteeUser,
  createTestRole,
  deleteGranteeUser,
  deleteTestRole,
  grantListManageOn,
  loginAs,
  testbatch,
  DEFAULT_GRANTEE_PASSWORD,
} from "../../__utility__/access-manage-test-helper";
import {
  pad2,
  parseFamilies,
  parsePositiveInt,
  rowCount,
} from "../../__utility__/sys-visibility-perf";

const DEPTH = parsePositiveInt(process.env.VISPERF_DEPTH, 6);
const WIDTH = parsePositiveInt(process.env.VISPERF_WIDTH, 20);
const N_RESOURCES = parsePositiveInt(process.env.VISPERF_RESOURCES, 20);
const FAMILIES = parseFamilies(process.env.VISPERF_FAMILIES, [
  "ssh",
  "ip",
  "rdp",
  "secrets",
  "http",
]);

const PREFIX = ("vp_" + (testbatch || "local")).toLowerCase().replace(/[^a-z0-9_]/g, "_");
const GRANTEE = ("test_visperf_" + (testbatch || "local")).toLowerCase();
const LEAF = PREFIX + "_leaf";

function chainName(i: number): string {
  return PREFIX + "_c" + pad2(i);
}

function midName(i: number): string {
  return PREFIX + "_m" + pad2(i);
}

function resName(family: string, i: number): string {
  return PREFIX + "_" + family + "_" + pad2(i);
}

function rdpDetails(hostname: string): string {
  return "'{\"_protocol\":\"rdp\",\"hostname\":\"" + hostname + "\",\"username\":\"user\"}'";
}

async function grantRole(
  api: MamoriService,
  roleId: string,
  toUserOrRole: string,
): Promise<void> {
  const granted = await io_utils.noThrow(
    new io_role.Role(roleId).grantTo(api, toUserOrRole, false),
  );
  expect(granted).toSucceed();
}

async function ensureRole(api: MamoriService, name: string): Promise<void> {
  await createTestRole(api, name, { cascade: true });
}

async function dropRole(api: MamoriService, name: string): Promise<void> {
  await deleteTestRole(api, name, true);
}

/**
 * Build deep chain + wide fan-in to leaf; grant chain_01 and all mids to grantee;
 * attach leaf to chain_D (diamond).
 */
async function buildRoleGraph(api: MamoriService): Promise<void> {
  await ensureRole(api, LEAF);
  for (let d = 1; d <= DEPTH; d++) {
    await ensureRole(api, chainName(d));
  }
  for (let w = 1; w <= WIDTH; w++) {
    await ensureRole(api, midName(w));
  }

  for (let d = 2; d <= DEPTH; d++) {
    await grantRole(api, chainName(d), chainName(d - 1));
  }
  await grantRole(api, LEAF, chainName(DEPTH));
  await grantRole(api, chainName(1), GRANTEE);

  for (let w = 1; w <= WIDTH; w++) {
    await grantRole(api, LEAF, midName(w));
    await grantRole(api, midName(w), GRANTEE);
  }
}

async function tearDownRoleGraph(api: MamoriService): Promise<void> {
  for (let w = 1; w <= WIDTH; w++) {
    await dropRole(api, midName(w));
  }
  for (let d = DEPTH; d >= 1; d--) {
    await dropRole(api, chainName(d));
  }
  await dropRole(api, LEAF);
}

async function grantListOnAll(
  api: MamoriService,
  noun: string,
  family: string,
): Promise<void> {
  for (let i = 1; i <= N_RESOURCES; i++) {
    const name = resName(family, i);
    expect(await grantListManageOn(api, "list", noun, name, LEAF)).toSucceed();
  }
}

async function grantUsageSql(
  api: MamoriService,
  sql: string,
): Promise<void> {
  expect(await io_utils.noThrow(api.select(sql))).toSucceed();
}

type FamilySpec = {
  family: string;
  /** When set, grant LIST <noun> ON each resource to leaf. Omit for families without LIST (e.g. HTTP). */
  listNoun?: string;
  bareSql: string;
  gridSql: string;
  createAll: (api: MamoriService) => Promise<void>;
  dropAll: (api: MamoriService) => Promise<void>;
  grantUsage?: (api: MamoriService) => Promise<void>;
};

function familySpecs(): FamilySpec[] {
  const all: FamilySpec[] = [
    {
      family: "ssh",
      listNoun: "ssh logins",
      bareSql: "select count(*) as cnt from SYS.SSH_LOGINS",
      gridSql:
        "select count(*) as cnt from (" +
        " select a.name," +
        " case when exists (select 1 from SYS.PERMISSIONS b" +
        "   where b.permissiontype='SSH' and lower(b.key_name)=lower(a.name))" +
        " then true else false end is_granted" +
        " from SYS.SSH_LOGINS a" +
        ") data",
      createAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          const name = resName("ssh", i);
          await io_utils.ignoreError(api.select("call delete_ssh_login('" + name + "')"));
          const made = await io_utils.noThrow(
            api.select(
              "call add_ssh_login('" +
                name +
                "', 'ssh://user@127.0.0.1', null, '', '', '30')",
            ),
          );
          expect(made).toSucceed();
        }
      },
      dropAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await io_utils.ignoreError(
            api.select("call delete_ssh_login('" + resName("ssh", i) + "')"),
          );
        }
      },
      grantUsage: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await grantUsageSql(
            api,
            "grant ssh on " + resName("ssh", i) + " to " + LEAF,
          );
        }
      },
    },
    {
      family: "ip",
      listNoun: "ip resources",
      bareSql: "select count(*) as cnt from SYS.IP_RESOURCES",
      gridSql:
        "select count(*) as cnt from (" +
        " select distinct a.name," +
        " case when b.id is not null then true else false end is_granted" +
        " from SYS.IP_RESOURCES a" +
        " left join SYS.PERMISSIONS b on (lower(a.name)=lower(b.key_name)" +
        "   and b.permissiontype='IP USAGE' and b.status='active')" +
        ") data",
      createAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          const name = resName("ip", i);
          await io_utils.ignoreError(api.select('drop ip resource "' + name + '"'));
          // unique /32 in 10.200.x.y
          const a = Math.floor((i - 1) / 254);
          const b = ((i - 1) % 254) + 1;
          const made = await io_utils.noThrow(
            api.select(
              'create ip resource "' + name + '" 10.200.' + a + "." + b + "/32",
            ),
          );
          expect(made).toSucceed();
        }
      },
      dropAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await io_utils.ignoreError(
            api.select('drop ip resource "' + resName("ip", i) + '"'),
          );
        }
      },
      grantUsage: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await grantUsageSql(
            api,
            "grant ip usage on " + resName("ip", i) + " to " + LEAF,
          );
        }
      },
    },
    {
      family: "rdp",
      listNoun: "remote desktops",
      bareSql: "select count(*) as cnt from SYS.REMOTE_DESKTOPS",
      gridSql:
        "select count(*) as cnt from (" +
        " select a.name," +
        " case when exists (select 1 from SYS.PERMISSIONS b" +
        "   where b.permissiontype='RDP' and lower(b.key_name)=lower(a.name))" +
        " then true else false end is_granted" +
        " from SYS.REMOTE_DESKTOPS a" +
        ") data",
      createAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          const name = resName("rdp", i);
          await io_utils.ignoreError(
            api.select("call delete_remote_desktop('" + name + "')"),
          );
          const made = await io_utils.noThrow(
            api.select(
              "call add_remote_desktop('" +
                name +
                "', " +
                rdpDetails("127.0.0." + ((i % 200) + 1)) +
                ")",
            ),
          );
          expect(made).toSucceed();
        }
      },
      dropAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await io_utils.ignoreError(
            api.select(
              "call delete_remote_desktop('" + resName("rdp", i) + "')",
            ),
          );
        }
      },
      grantUsage: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await grantUsageSql(
            api,
            "grant rdp on " + resName("rdp", i) + " to " + LEAF,
          );
        }
      },
    },
    {
      family: "secrets",
      listNoun: "secrets",
      bareSql: "select count(*) as cnt from SYS.SECRETS",
      gridSql:
        "select count(*) as cnt from (" +
        " select a.name," +
        " case when exists (select 1 from SYS.PERMISSIONS b" +
        "   where lower(a.name)=lower(b.key_name) and b.permissiontype='REVEAL SECRET'" +
        "   and b.status='active')" +
        " then true else false end is_granted" +
        " from SYS.SECRETS a" +
        ") data",
      createAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          const name = resName("secrets", i);
          const rows: any = await io_utils.noThrow(
            api.select(
              "select id from SYS.SECRETS where lower(name)=lower('" +
                name +
                "')",
            ),
          );
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const id = row.id || row.ID;
              if (id != null) {
                await io_utils.ignoreError(
                  api.select("call delete_secret(" + id + ")"),
                );
              }
            }
          }
          const made = await io_utils.noThrow(
            api.select(
              "call create_secret('" +
                name +
                "', 'fixture-value-" +
                i +
                "', null, null, null, null, false, 'text', null, null, null)",
            ),
          );
          expect(made).toSucceed();
        }
      },
      dropAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          const name = resName("secrets", i);
          const rows: any = await io_utils.noThrow(
            api.select(
              "select id from SYS.SECRETS where lower(name)=lower('" +
                name +
                "')",
            ),
          );
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const id = row.id || row.ID;
              if (id != null) {
                await io_utils.ignoreError(
                  api.select("call delete_secret(" + id + ")"),
                );
              }
            }
          }
        }
      },
      grantUsage: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await grantUsageSql(
            api,
            "grant secret usage on " + resName("secrets", i) + " to " + LEAF,
          );
          await grantUsageSql(
            api,
            "grant reveal secret on " + resName("secrets", i) + " to " + LEAF,
          );
        }
      },
    },
    {
      family: "http",
      // No LIST HTTP RESOURCES permission — visibility is HTTP ACCESS (+ requestable).
      bareSql: "select count(*) as cnt from SYS.HTTP_RESOURCES",
      gridSql:
        "select count(*) as cnt from (" +
        " select distinct a.name," +
        " case when b.id is not null then true else false end is_granted" +
        " from SYS.HTTP_RESOURCES a" +
        " left join SYS.PERMISSIONS b on (a.name=b.key_name" +
        "   and b.permissiontype='HTTP ACCESS' and b.status='active')" +
        ") data",
      createAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          const name = resName("http", i);
          await io_utils.ignoreError(
            new io_http_resource.HTTPResource(name).delete(api),
          );
          // Unique host per resource — Hub keys HTTP resources by host:port.
          const created = new io_http_resource.HTTPResource(name)
            .withURL("https://vp-http-" + i + ".localhost/perf")
            .withDescription("visperf " + i)
            .withExcludeFromPAC(false);
          const r: any = await io_utils.noThrow(created.create(api));
          // create() returns row {status:"ok"}, not the usual errors:false shape
          expect(r && (r.status === "ok" || r.errors === false)).toBe(true);
        }
      },
      dropAll: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          await io_utils.ignoreError(
            new io_http_resource.HTTPResource(resName("http", i)).delete(api),
          );
        }
      },
      grantUsage: async (api) => {
        for (let i = 1; i <= N_RESOURCES; i++) {
          const name = resName("http", i);
          const granted = await io_utils.noThrow(
            new io_http_resource.HTTPResource(name).grantTo(api, LEAF),
          );
          expect(granted.errors).toBe(false);
        }
      },
    },
  ];
  return all.filter((s) => FAMILIES.indexOf(s.family) >= 0);
}

describe("SYS visibility TVF (role-tree stress)", () => {
  let api: MamoriService;
  const specs = familySpecs();

  beforeAll(async () => {
    // eslint-disable-next-line no-console
    console.log(
      "[vistvf] setup prefix=" +
        PREFIX +
        " grantee=" +
        GRANTEE +
        " depth=" +
        DEPTH +
        " width=" +
        WIDTH +
        " n=" +
        N_RESOURCES +
        " families=" +
        FAMILIES.join(","),
    );
    api = await adminLogin();
    await deleteGranteeUser(api, GRANTEE);
    await createGranteeUser(api, GRANTEE, DEFAULT_GRANTEE_PASSWORD);
    await buildRoleGraph(api);
  }, 600000);

  afterAll(async () => {
    if (api) {
      for (const spec of specs) {
        await io_utils.ignoreError(spec.dropAll(api));
      }
      await io_utils.ignoreError(tearDownRoleGraph(api));
      await io_utils.ignoreError(deleteGranteeUser(api, GRANTEE));
      await io_utils.ignoreError(api.logout());
    }
  }, 600000);

  for (const spec of specs) {
    test(
      spec.family +
        " TVF lists fixture under depth=" +
        DEPTH +
        " width=" +
        WIDTH +
        " n=" +
        N_RESOURCES,
      async () => {
        await spec.createAll(api);
        if (spec.listNoun) {
          await grantListOnAll(api, spec.listNoun, spec.family);
        }
        if (spec.grantUsage) {
          await spec.grantUsage(api);
        }

        const granteeApi = await loginAs(GRANTEE, DEFAULT_GRANTEE_PASSWORD);
        try {
          const sysTree: any = await io_utils.noThrow(
            granteeApi.select(
              "select count(*) as cnt from SYS.GRANTEE_ROLE_TREE('" +
                GRANTEE.replace(/'/g, "''") +
                "')",
            ),
          );
          const roleTreeCount = rowCount(sysTree);
          // Width mids + chain + leaf should exceed depth alone.
          expect(roleTreeCount == null || roleTreeCount > DEPTH).toBe(true);

          const bare: any = await io_utils.noThrow(
            granteeApi.select(spec.bareSql),
          );
          expect(bare).toSucceed();
          const bareCnt = rowCount(bare);
          expect(bareCnt).not.toBeNull();
          expect(bareCnt as number).toBeGreaterThanOrEqual(N_RESOURCES);

          const grid: any = await io_utils.noThrow(
            granteeApi.select(spec.gridSql),
          );
          expect(grid).toSucceed();
          const gridCnt = rowCount(grid);
          expect(gridCnt).not.toBeNull();
          expect(gridCnt as number).toBeGreaterThanOrEqual(N_RESOURCES);

          // eslint-disable-next-line no-console
          console.log(
            "[vistvf]",
            spec.family,
            "roleTree=" + roleTreeCount,
            "bare=" + bareCnt,
            "grid=" + gridCnt,
          );
        } finally {
          await io_utils.ignoreError(granteeApi.logout());
          await spec.dropAll(api);
        }
      },
      600000,
    );
  }
});
