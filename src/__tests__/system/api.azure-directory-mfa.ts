/**
 * Azure replace-device-token MFA (ch10588) — admin only, no subject login.
 *
 * For replace true then false:
 *   set provider flag → add directory user → ENROLL_DIRECTORY_MFA_IF_NEEDED →
 *   count pushtotp rows in SYS.USER_AUTHENTICATION_PROVIDERS → drop user.
 * Expect count > 0 when replace is true, else 0. Restore provider at end.
 *
 * MAMORI_AZURE_USER is the Graph search key (UPN or mail). Hub stores the user
 * under AZURE_AD_DIRECTORY_USER_IDENTIFIER (default email); local asserts use
 * the create result shortname (canonical Mamori username).
 *
 * Create uses CALL ADD_DIRECTORY_USER via api.select so result rows are returned
 * (POST /v1/directory_users must use Query.select for the same reason).
 *
 * Env: MAMORI_SERVER, MAMORI_USERNAME, MAMORI_PASSWORD
 * Optional: MAMORI_AZURE_USER, MAMORI_AZURE_PROVIDER
 */
import { MamoriService } from "../../api";
import { DirectoryUser, MFA_PROVIDER } from "../../user";
import { noThrow, ignoreError } from "../../utils";
import {
  INSECURE_HTTPS,
  assertOperationOk,
  col,
  directoryUserRows,
  findAzureDirectoryProvider,
  isApiError,
  rowsOf,
} from "../../__utility__/auth-test-harness";
import { selectQuery, sleep } from "../../__utility__/test-helper";
import "../../__utility__/jest/error_matcher";

const testbatch = process.env.MAMORI_TEST_BATCH || "";
const host = process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_PASSWORD || "";
const preferredAzureProvider = process.env.MAMORI_AZURE_PROVIDER || "";
const azureUser =
  process.env.MAMORI_AZURE_USER || "testuser@omarmamori.onmicrosoft.com";

const PROVIDER_RELOAD_MS = 5000;
const DEFAULT_DIR_USER_ID = "email";

type ProviderSnapshot = {
  replace_device_token_workflow: string;
  mfa_provider: string;
  portal_local_auth_mfa: string;
  resource_access_mfa: string;
};

const gated =
  host && username && password && azureUser ? describe : describe.skip;

gated(
  "azure directory MFA by replace_device_token_workflow" +
    (testbatch ? " " + testbatch : ""),
  () => {
    let api: MamoriService;
    let azureName = "";
    let azureType = "azure";
    /** Canonical Mamori username from last successful create (shortname). */
    let mamoriUser = "";
    let directoryUserIdentifier = DEFAULT_DIR_USER_ID;
    let original: ProviderSnapshot = {
      replace_device_token_workflow: "false",
      mfa_provider: "",
      portal_local_auth_mfa: "",
      resource_access_mfa: "",
    };

    function optString(props: any, key: string, fallback: string = ""): string {
      if (props == null || props[key] == null) {
        return fallback;
      }
      return String(props[key]);
    }

    function subjectUser(): string {
      return mamoriUser || azureUser;
    }

    async function updateAzureOptions(opts: {
      replace_device_token_workflow: string;
      mfa_provider?: string;
      portal_local_auth_mfa?: string;
      resource_access_mfa?: string;
    }): Promise<void> {
      const body: any = {
        name: azureName,
        type: azureType,
        replace_device_token_workflow: opts.replace_device_token_workflow,
      };
      if (opts.mfa_provider !== undefined) {
        body.mfa_provider = opts.mfa_provider;
      }
      if (opts.portal_local_auth_mfa !== undefined) {
        body.portal_local_auth_mfa = opts.portal_local_auth_mfa;
      }
      if (opts.resource_access_mfa !== undefined) {
        body.resource_access_mfa = opts.resource_access_mfa;
      }
      const r = await noThrow(api.update_provider(azureName, body));
      expect(r && (r as any).errors).not.toBe(true);
      await sleep(PROVIDER_RELOAD_MS);
    }

    async function restoreOriginal(): Promise<void> {
      if (!azureName) {
        return;
      }
      await ignoreError(
        api.update_provider(azureName, {
          name: azureName,
          type: azureType,
          replace_device_token_workflow: original.replace_device_token_workflow,
          mfa_provider: original.mfa_provider,
          portal_local_auth_mfa: original.portal_local_auth_mfa,
          resource_access_mfa: original.resource_access_mfa,
        }),
      );
    }

    /**
     * Resolve Hub canonical username (shortname) via DIRECTORY_SEARCH.
     * Differs from MAMORI_AZURE_USER when AZURE_AD_DIRECTORY_USER_IDENTIFIER is email
     * and Azure mail ≠ UPN.
     */
    async function resolveCanonicalUsername(): Promise<string> {
      const escapedProvider = azureName.replace(/'/g, "''");
      const escapedSearch = azureUser.replace(/'/g, "''");
      const found = await noThrow(
        api.select(
          "CALL DIRECTORY_SEARCH('" +
            escapedProvider +
            "', '" +
            escapedSearch +
            "')",
        ),
      );
      if (isApiError(found)) {
        return "";
      }
      const rows = rowsOf(found);
      if (rows.length === 0) {
        return "";
      }
      return String(col(rows[0], "shortname") || "").trim();
    }

    async function deleteDirectoryUserByCall(name: string): Promise<void> {
      const escaped = name.replace(/'/g, "''");
      await ignoreError(
        api.select("CALL DELETE_DIRECTORY_USER('', '" + escaped + "')"),
      );
    }

    async function dropDirectoryUser(): Promise<void> {
      const canonical = await resolveCanonicalUsername();
      const names = Array.from(
        new Set(
          [azureUser, mamoriUser, canonical].filter(
            (n) => !!n && n.trim() !== "",
          ),
        ),
      );
      for (const name of names) {
        await ignoreError(new DirectoryUser(azureName, name).delete(api));
        await deleteDirectoryUserByCall(name);
      }
      mamoriUser = "";
    }

    function alreadyExistsUsername(createResult: unknown): string {
      const msg =
        createResult && typeof createResult === "object"
          ? String(
              (createResult as any).response?.data?.message ||
                (createResult as any).message ||
                "",
            )
          : "";
      const m = msg.match(/Directory user\s+(.+?)\s+already exists/i);
      return m && m[1] ? m[1].trim() : "";
    }

    /** Create via CALL+select so Hub result rows (shortname) are returned. */
    async function createDirectoryUserOnce(): Promise<unknown> {
      const escapedProvider = azureName.replace(/'/g, "''");
      const escapedUser = azureUser.replace(/'/g, "''");
      return noThrow(
        api.select(
          "CALL ADD_DIRECTORY_USER('" +
            escapedProvider +
            "', '" +
            escapedUser +
            "')",
        ),
      );
    }

    async function addDirectoryUser(): Promise<void> {
      await dropDirectoryUser();
      let createResult = await createDirectoryUserOnce();
      const existsAs = alreadyExistsUsername(createResult);
      if (existsAs) {
        await ignoreError(new DirectoryUser(azureName, existsAs).delete(api));
        await deleteDirectoryUserByCall(existsAs);
        createResult = await createDirectoryUserOnce();
      }
      if (isApiError(createResult)) {
        throw new Error(
          "directory user create failed: " + JSON.stringify(createResult),
        );
      }
      assertOperationOk("directory user create", createResult);
      const created = rowsOf(createResult);
      expect(created.length).toBeGreaterThan(0);
      const row = created[0];
      const shortname = String(col(row, "shortname") || "").trim();
      const email = String(col(row, "email") || "").trim();
      expect(shortname.length).toBeGreaterThan(0);
      if (directoryUserIdentifier.toLowerCase() === "email" && email) {
        expect(shortname.toLowerCase()).toBe(email.toLowerCase());
      }
      mamoriUser = shortname;
      const rows = await directoryUserRows(api, mamoriUser);
      expect(rows.length).toBeGreaterThan(0);
    }

    async function enrollDirectoryMfaIfNeeded(): Promise<void> {
      const subject = subjectUser();
      const r = await noThrow(
        api.call("ENROLL_DIRECTORY_MFA_IF_NEEDED", subject, azureName),
      );
      if (isApiError(r)) {
        throw new Error(
          "ENROLL_DIRECTORY_MFA_IF_NEEDED failed: " + JSON.stringify(r),
        );
      }
    }

    async function countPushTotpRows(): Promise<number> {
      const escaped = subjectUser().replace(/'/g, "''");
      const rows = await selectQuery(
        api,
        "SELECT * FROM SYS.USER_AUTHENTICATION_PROVIDERS" +
          " WHERE lower(user_name) = lower('" +
          escaped +
          "')" +
          " AND lower(provider_name) = 'pushtotp'",
      );
      if (rows && rows.errors) {
        throw new Error(
          "SYS.USER_AUTHENTICATION_PROVIDERS query failed: " +
            JSON.stringify(rows),
        );
      }
      return Array.isArray(rows) ? rows.length : 0;
    }

    beforeAll(async () => {
      api = new MamoriService(host, INSECURE_HTTPS);
      await api.login(username, password);

      const azure = await findAzureDirectoryProvider(api, preferredAzureProvider);
      azureName = azure.name;
      azureType = azure.type;
      const props = azure.properties || {};
      directoryUserIdentifier = optString(
        props,
        "AZURE_AD_DIRECTORY_USER_IDENTIFIER",
        DEFAULT_DIR_USER_ID,
      );
      original = {
        replace_device_token_workflow: optString(
          props,
          "replace_device_token_workflow",
          "false",
        ),
        mfa_provider: optString(props, "mfa_provider", ""),
        portal_local_auth_mfa: optString(props, "portal_local_auth_mfa", ""),
        resource_access_mfa: optString(props, "resource_access_mfa", ""),
      };
    });

    afterAll(async () => {
      await ignoreError(dropDirectoryUser());
      await restoreOriginal();
      await ignoreError(api.logout());
    });

    test(
      "replace true then false: pushtotp row count follows replace_device_token_workflow",
      async () => {
        const mfaOpts = {
          mfa_provider: MFA_PROVIDER.PUSHTOTP,
          portal_local_auth_mfa: MFA_PROVIDER.PUSHTOTP,
          resource_access_mfa: MFA_PROVIDER.PUSHTOTP,
        };

        await updateAzureOptions({
          replace_device_token_workflow: "true",
          ...mfaOpts,
        });
        await dropDirectoryUser();
        await addDirectoryUser();
        await enrollDirectoryMfaIfNeeded();
        expect(await countPushTotpRows()).toBeGreaterThan(0);

        await dropDirectoryUser();

        await updateAzureOptions({
          replace_device_token_workflow: "false",
          ...mfaOpts,
        });
        await addDirectoryUser();
        await enrollDirectoryMfaIfNeeded();
        expect(await countPushTotpRows()).toBe(0);

        await dropDirectoryUser();
        await restoreOriginal();
      },
      180000,
    );
  },
);
