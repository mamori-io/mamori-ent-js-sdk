/**
 * Env-gated Azure directory provider lifecycle, directory identifier toggle,
 * admin ENROLL_DIRECTORY_MFA_IF_NEEDED (replace/PushTOTP), replace-device-token
 * portal-login paths, and validate-user-login
 * (VALIDATE AUTHENTICATION … WITH PROVIDER) for skip device code on/off.
 *
 * Required env (else describe skipped):
 *   MAMORI_SERVER, MAMORI_USERNAME, MAMORI_PASSWORD
 *   MAMORI_AZURE_APP_ID, MAMORI_AZURE_SECRET
 *   MAMORI_AZURE_AUTHORITY_URL + MAMORI_AZURE_TOKEN_ENDPOINT
 *     (or MAMORI_AZURE_TENANT_ID to synthesize those URLs; tenant_id is also
 *     sent on create when set or parseable from the authority/token URL)
 *
 * Optional:
 *   MAMORI_AZURE_PROVIDER (default test_azure_${MAMORI_TEST_BATCH})
 *   MAMORI_AZURE_RESOURCE (default Graph GUID)
 *   MAMORI_AZURE_USER_EMAIL / MAMORI_AZUER_USER_EMAIL, MAMORI_AZURE_USER_UPN
 *     (required for directory-identifier, enroll-MFA, and device-code tests)
 *   MAMORI_AZURE_USER_PASSWORD (required for skip-device portal/validate tests)
 */
import { MamoriService, io_https, io_utils } from "../../api";
import {
  assertNoMamoriMfaEnrollment,
  authProviderRows,
  col,
  DEVICE_CODE_FLOW_EVENT_NEEDLES,
  firePortalLogin,
  fireValidateProvider,
  isApiError,
  isNoOauthPortalSessionFailure,
  killOpenSessionsForUser,
  listAuthEventsRecent,
  listConnectionLogForUser,
  mamoriMfaEnrollmentRows,
  messagesContainAny,
  INSECURE_HTTPS,
  PORTAL_LOGIN_APPLICATION,
} from "../../__utility__/auth-test-harness";

/** Client application for VALIDATE AUTHENTICATION … WITH PROVIDER. */
const HUB_USER_VALIDATION_APPLICATION = "Mamori Hub User Validation";
import {
  addAzureDirectoryUserBySearch,
  azureCredentialsFromEnv,
  azureProviderCreateBody,
  azureValidateReady,
  countPushTotpRows,
  createProviderAsserted,
  dropAzureDirectoryUserCandidates,
  dropProviderIgnore,
  enrollDirectoryMfaIfNeeded,
  getDefaultProviderChain,
  getProviderAsserted,
  setDefaultProviderChain,
  updateAzureDirectoryMfa,
  updateAzureDirectoryUserIdentifier,
  updateAzureProviderOption,
  updateAzureReplaceDeviceToken,
  validateProviderAsserted,
} from "../../__utility__/oauth-directory-provider-harness";
import { sleep } from "../../__utility__/test-helper";

const testbatch = process.env.MAMORI_TEST_BATCH || "";
const host = process.env.MAMORI_SERVER || "";
const username = process.env.MAMORI_USERNAME || "";
const password = process.env.MAMORI_PASSWORD || "";

/** keepAlive false: shared Agent sockets otherwise keep Jest from exiting. */
const INSECURE = new io_https.Agent({
  rejectUnauthorized: false,
  keepAlive: false,
});

const azureReady =
  !!(host && username && password) && azureValidateReady();
const describeIf = azureReady ? describe : describe.skip;

describeIf(
  "Azure authentication provider" + (testbatch ? " " + testbatch : ""),
  () => {
    let api: MamoriService;
    /** Separate Cirro session for connection-log / event reads while validate OFF holds api. */
    let apiProbe: MamoriService;
    /** Abort fns for in-flight OFF portal/validate HTTP so Jest can exit. */
    const pendingOffAborts: Array<() => void> = [];
    const creds = azureCredentialsFromEnv();
    const providerName = creds.providerName;
    const userUpn = creds.userUpn;
    const userEmail = creds.userEmail;
    const userPassword = creds.userPassword;
    let originalChain: string[] = [];

    beforeAll(async () => {
      api = new MamoriService(host, INSECURE);
      await api.login(username, password);
      apiProbe = new MamoriService(host, INSECURE);
      await apiProbe.login(username, password);
      originalChain = await getDefaultProviderChain(api);
      await dropAzureDirectoryUserCandidates(
        api,
        providerName,
        userEmail,
        userUpn,
      );
      await dropProviderIgnore(api, providerName);
      originalChain = originalChain.filter(
        (n) => n.toLowerCase() !== providerName.toLowerCase(),
      );
      await setDefaultProviderChain(api, originalChain);
      await createProviderAsserted(api, azureProviderCreateBody(providerName));
    });

    afterAll(async () => {
      // Cancel any leftover OFF HTTP so Jest does not see open handles.
      while (pendingOffAborts.length) {
        const abort = pendingOffAborts.pop();
        if (abort) {
          try {
            abort();
          } catch (_e) {
            // ignore
          }
        }
      }
      // Use probe session: primary api may still be held by an aborted validate OFF.
      const client = apiProbe || api;
      // Clear timeout when work wins so Jest does not see orphan Timers.
      const race = (p: Promise<any>, ms: number = 8000) =>
        new Promise<any>((resolve) => {
          const timer = setTimeout(() => resolve(undefined), ms);
          Promise.resolve(p)
            .catch(() => undefined)
            .then((v) => {
              clearTimeout(timer);
              resolve(v);
            });
        });
      await race(
        dropAzureDirectoryUserCandidates(
          client,
          providerName,
          userEmail,
          userUpn,
        ),
      );
      await race(updateAzureReplaceDeviceToken(client, providerName, false));
      await race(setDefaultProviderChain(client, originalChain));
      await race(dropProviderIgnore(client, providerName));
      await race(setDefaultProviderChain(client, originalChain));
      if (apiProbe) {
        await race(Promise.resolve(io_utils.ignoreError(apiProbe.logout())), 3000);
      }
      if (api) {
        await race(Promise.resolve(io_utils.ignoreError(api.logout())), 3000);
      }
      try {
        INSECURE.destroy();
      } catch (_e) {
        // ignore
      }
      // Do not destroy shared INSECURE_HTTPS (module singleton used by harness).
      // Agent.destroy marks sockets destroyed, but TLS ShutdownWrap / Timers can linger.
      const forceCloseHandles = () => {
        const handles = (process as any)._getActiveHandles?.() || [];
        for (const h of handles) {
          const name =
            h && h.constructor && h.constructor.name
              ? String(h.constructor.name)
              : "";
          if (
            name !== "TLSSocket" &&
            name !== "Socket" &&
            name !== "Timeout" &&
            name !== "Immediate"
          ) {
            continue;
          }
          try {
            if (typeof h.destroy === "function") {
              h.destroy();
            }
          } catch (_e) {
            // ignore
          }
          try {
            if (typeof h.unref === "function") {
              h.unref();
            }
          } catch (_e) {
            // ignore
          }
        }
      };
      forceCloseHandles();
      const drainStart = Date.now();
      let lastHandles: any[] = [];
      let lastRequests: any[] = [];
      while (Date.now() - drainStart < 2000) {
        lastHandles = (process as any)._getActiveHandles?.() || [];
        lastRequests = (process as any)._getActiveRequests?.() || [];
        const hasTls = lastHandles.some(
          (h: any) =>
            h &&
            h.constructor &&
            (h.constructor.name === "TLSSocket" ||
              h.constructor.name === "Socket"),
        );
        const hasTimer = lastHandles.some(
          (h: any) =>
            h &&
            h.constructor &&
            (h.constructor.name === "Timeout" ||
              h.constructor.name === "Immediate"),
        );
        const hasShutdown = lastRequests.some(
          (r: any) =>
            r && r.constructor && String(r.constructor.name) === "ShutdownWrap",
        );
        if (!hasTls && !hasTimer && !hasShutdown) {
          break;
        }
        forceCloseHandles();
        await new Promise((r) => setImmediate(r));
      }
    }, 30000);

    test("azure provider create / validate / chain", async () => {
      const got = await getProviderAsserted(api, providerName);
      const type = got.provider_type || got.type;
      expect(String(type).toLowerCase()).toBe("azure");

      await validateProviderAsserted(api, providerName);

      const chainWithProvider = originalChain
        .filter((n) => n.toLowerCase() !== providerName.toLowerCase())
        .concat([providerName]);
      await setDefaultProviderChain(api, chainWithProvider);

      const afterAppend = await getDefaultProviderChain(api);
      expect(afterAppend.map((n) => n.toLowerCase())).toContain(
        providerName.toLowerCase(),
      );

      await setDefaultProviderChain(api, originalChain);
      const restored = await getDefaultProviderChain(api);
      expect(restored.map((n) => n.toLowerCase())).not.toContain(
        providerName.toLowerCase(),
      );
      expect(restored.map((n) => n.toLowerCase())).toEqual(
        originalChain.map((n) => n.toLowerCase()),
      );
    });

    const dirIdReady = !!(userUpn && userEmail);
    const dirIdTest = dirIdReady ? test : test.skip;

    dirIdTest(
      "directory_user_identifier email then userPrincipalName",
      async () => {
        await dropAzureDirectoryUserCandidates(
          api,
          providerName,
          userEmail,
          userUpn,
        );

        await updateAzureDirectoryUserIdentifier(api, providerName, "email");
        const shortnameEmail = await addAzureDirectoryUserBySearch(
          api,
          providerName,
          userUpn,
        );
        expect(shortnameEmail.toLowerCase()).toBe(userEmail.toLowerCase());
        await dropAzureDirectoryUserCandidates(
          api,
          providerName,
          userEmail,
          userUpn,
          shortnameEmail,
        );

        await updateAzureDirectoryUserIdentifier(
          api,
          providerName,
          "userPrincipalName",
        );
        const shortnameUpn = await addAzureDirectoryUserBySearch(
          api,
          providerName,
          userUpn,
        );
        expect(shortnameUpn.toLowerCase()).toBe(userUpn.toLowerCase());
        await dropAzureDirectoryUserCandidates(
          api,
          providerName,
          userEmail,
          userUpn,
          shortnameUpn,
        );
      },
      120000,
    );

    const enrollMfaTest = dirIdReady ? test : test.skip;

    enrollMfaTest(
      "replace true then false: ENROLL_DIRECTORY_MFA_IF_NEEDED pushtotp rows",
      async () => {
        await updateAzureDirectoryUserIdentifier(api, providerName, "email");
        await dropAzureDirectoryUserCandidates(
          api,
          providerName,
          userEmail,
          userUpn,
        );

        await updateAzureDirectoryMfa(api, providerName, true);
        await dropAzureDirectoryUserCandidates(
          api,
          providerName,
          userEmail,
          userUpn,
        );
        const shortnameOn = await addAzureDirectoryUserBySearch(
          api,
          providerName,
          userUpn,
        );
        expect(shortnameOn.toLowerCase()).toBe(userEmail.toLowerCase());
        await enrollDirectoryMfaIfNeeded(api, shortnameOn, providerName);
        expect(await countPushTotpRows(api, shortnameOn)).toBeGreaterThan(0);

        await dropAzureDirectoryUserCandidates(
          api,
          providerName,
          userEmail,
          userUpn,
          shortnameOn,
        );

        await updateAzureDirectoryMfa(api, providerName, false);
        const shortnameOff = await addAzureDirectoryUserBySearch(
          api,
          providerName,
          userUpn,
        );
        expect(shortnameOff.toLowerCase()).toBe(userEmail.toLowerCase());
        await enrollDirectoryMfaIfNeeded(api, shortnameOff, providerName);
        expect(await countPushTotpRows(api, shortnameOff)).toBe(0);

        await dropAzureDirectoryUserCandidates(
          api,
          providerName,
          userEmail,
          userUpn,
          shortnameOff,
        );
      },
      180000,
    );

    const skipDeviceReady =
      !!(userUpn && userEmail) && !!userPassword;
    const skipDeviceTest = skipDeviceReady ? test : test.skip;

    type SkipDeviceAction = "portal" | "validate";

    type ProviderConfigSnapshot = {
      replace_device_token_workflow: string;
      mfa_provider: string;
      portal_local_auth_mfa: string;
      resource_access_mfa: string;
    };

    type SkipDeviceLoginContext = {
      action: SkipDeviceAction;
      loginUser: string;
      skipDeviceCode: boolean;
      providerConfig: ProviderConfigSnapshot;
      loginResult: any;
      connectionId: string | number | undefined;
      /** client_application from the connection log row we selected (no SQL filter on app). */
      connectionClientApplication: string;
      /** resource_access_type from that connection log row. */
      connectionResourceAccessType: string;
      connectionRows: any[];
      events: any[];
      authProviderRows: any[];
      mfaRows: any[];
    };

    function loginFailureMessage(result: unknown): string {
      if (result == null) {
        return "";
      }
      if (typeof result === "string") {
        return result;
      }
      const r = result as any;
      return String(
        r.response?.data?.error ||
          r.response?.data?.message ||
          r.message ||
          r.error ||
          JSON.stringify(result),
      );
    }

    function snapshotProviderConfig(got: any): ProviderConfigSnapshot {
      const props = (got && got.properties) || {};
      const opt = (key: string) =>
        String(props[key] != null ? props[key] : "").trim();
      return {
        replace_device_token_workflow: opt("replace_device_token_workflow"),
        mfa_provider: opt("mfa_provider"),
        portal_local_auth_mfa: opt("portal_local_auth_mfa"),
        resource_access_mfa: opt("resource_access_mfa"),
      };
    }

    /** Shared: directory user + identifier + provider on auth chain. */
    async function prepareDirectoryUserForLogin(): Promise<{
      loginUser: string;
      loginPassword: string;
    }> {
      const loginUser = userEmail;
      const loginPassword = userPassword;
      await dropAzureDirectoryUserCandidates(
        api,
        providerName,
        userEmail,
        userUpn,
      );
      await updateAzureDirectoryUserIdentifier(api, providerName, "email");
      const shortname = await addAzureDirectoryUserBySearch(
        api,
        providerName,
        userUpn,
      );
      expect(shortname.toLowerCase()).toBe(userEmail.toLowerCase());
      const chainWithProvider = originalChain
        .filter((n) => n.toLowerCase() !== providerName.toLowerCase())
        .concat([providerName]);
      await setDefaultProviderChain(api, chainWithProvider);
      return { loginUser, loginPassword };
    }

    /** Race a promise against a timer; always clearTimeout so Jest can exit. */
    function raceClearTimeout<T>(
      p: Promise<T>,
      ms: number,
      fallback?: T,
    ): Promise<T | undefined> {
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(fallback), ms);
        Promise.resolve(p)
          .catch(() => fallback as T)
          .then((v) => {
            clearTimeout(timer);
            resolve(v);
          });
      });
    }

    async function cleanupSkipDeviceScenario(): Promise<void> {
      // Prefer probe session so cleanup is not stuck behind an in-flight validate.
      const client = apiProbe || api;
      const race = (p: Promise<any>, ms: number = 5000) =>
        raceClearTimeout(p, ms, undefined);
      // Drop cached MFA/device-code requests left by aborted OFF HTTP.
      await race(
        Promise.resolve(
          io_utils.ignoreError(client.users_clear_authentication_requests()),
        ),
      );
      await race(
        updateAzureProviderOption(
          client,
          providerName,
          "replace_device_token_workflow",
          false,
        ),
      );
      await race(setDefaultProviderChain(client, originalChain));
      await race(
        dropAzureDirectoryUserCandidates(
          client,
          providerName,
          userEmail,
          userUpn,
        ),
      );
    }

    /**
     * Shared skip-device path for portal login and validate directory user.
     * Differs only by fire action + connection client application.
     */
    async function runSkipDeviceScenario(opts: {
      skipDeviceCode: boolean;
      action: SkipDeviceAction;
    }): Promise<SkipDeviceLoginContext> {
      const { skipDeviceCode, action } = opts;
      const { loginUser, loginPassword } = await prepareDirectoryUserForLogin();
      const clientApplication =
        action === "portal"
          ? PORTAL_LOGIN_APPLICATION
          : HUB_USER_VALIDATION_APPLICATION;

      await updateAzureProviderOption(
        api,
        providerName,
        "replace_device_token_workflow",
        skipDeviceCode,
      );
      const got = await getProviderAsserted(api, providerName);
      const providerConfig = snapshotProviderConfig(got);
      expect(providerConfig.replace_device_token_workflow.toLowerCase()).toBe(
        skipDeviceCode ? "true" : "false",
      );

      const probe = apiProbe || api;
      await killOpenSessionsForUser(probe, loginUser);
      await killOpenSessionsForUser(probe, userUpn);
      // Avoid "reusing cached request" / "cached request rejected" skipping device-code events.
      await Promise.resolve(
        io_utils.ignoreError(probe.users_clear_authentication_requests()),
      );

      let abortLogin: (() => void) | undefined;
      let loginPromise: Promise<any>;
      // OFF only needs early connection/events — keep HTTP timeout short to limit open handles.
      const offHttpTimeoutMs = 8000;
      if (action === "portal") {
        const fired = firePortalLogin(
          host,
          loginUser,
          loginPassword,
          skipDeviceCode ? 30000 : offHttpTimeoutMs,
          INSECURE,
        );
        loginPromise = fired.promise;
        abortLogin = fired.abort;
      } else {
        const fired = fireValidateProvider(
          api,
          providerName,
          loginUser,
          loginPassword,
          skipDeviceCode ? 30000 : offHttpTimeoutMs,
        );
        loginPromise = fired.promise;
        abortLogin = fired.abort;
      }

      let loginResult: any = null;
      try {
      if (skipDeviceCode) {
        // ON: replace-device fails fast (oauth portal session) — safe to await.
        loginResult = await loginPromise;
      } else {
        // OFF: Hub blocks on device-code (~3min). Do not await — fire and collect.
        loginPromise.catch(() => undefined);
        if (abortLogin) {
          pendingOffAborts.push(abortLogin);
        }
        await sleep(1000);
      }

      // Cap every follow-up lookup at 2s (no step should wait longer).
      // clearTimeout on win — Promise.race(sleep) leaves dangling timers that block Jest exit.
      const raceMs = (p: Promise<any>, ms: number = 2000, fallback: any = undefined) =>
        raceClearTimeout(p, ms, fallback);

      const parseStartMs = (raw: any): number => {
        if (raw == null) {
          return NaN;
        }
        const t = Date.parse(String(raw));
        return Number.isNaN(t) ? NaN : t;
      };

      /**
       * Connection log for login user, starttime within last 10s.
       * Do not filter by client_application in the query — record it for assert.
       * Uses search_connection_log (mamorisys has starttime; SYS.CONNECTIONS does not).
       */
      async function recentConnectionFromLog(): Promise<{
        id: string | number;
        clientApplication: string;
        resourceAccessType: string;
        starttime: any;
        rowCount: number;
        recentCount: number;
      } | undefined> {
        const rows = await listConnectionLogForUser(probe, loginUser, 40);
        const cutoff = Date.now() - 10000;
        const recent = (rows || []).filter((r: any) => {
          const ms = parseStartMs(col(r, "starttime") || col(r, "STARTTIME"));
          return !Number.isNaN(ms) && ms >= cutoff;
        });
        if (recent.length === 0) {
          return undefined;
        }
        const id = col(recent[0], "id") || col(recent[0], "connection_id");
        if (id == null) {
          return undefined;
        }
        return {
          id,
          clientApplication: String(col(recent[0], "client_application") || ""),
          resourceAccessType: String(
            col(recent[0], "resource_access_type") || "",
          ),
          starttime: col(recent[0], "starttime") || col(recent[0], "STARTTIME"),
          rowCount: (rows || []).length,
          recentCount: recent.length,
        };
      }

      let connectionId: string | number | undefined;
      let connectionClientApplication = "";
      let connectionResourceAccessType = "";
      let firstConn = await raceMs(recentConnectionFromLog(), 2000, undefined);
      // OFF: one short retry after fire (Hub may still be writing); then fail-fast.
      if (!firstConn && !skipDeviceCode) {
        await sleep(1000);
        firstConn = await raceMs(recentConnectionFromLog(), 2000, undefined);
      }
      if (firstConn) {
        connectionId = firstConn.id;
        connectionClientApplication = firstConn.clientApplication;
        connectionResourceAccessType = firstConn.resourceAccessType;
      }

      // Fail immediately if Hub did not write a connection-log row for this login.
      if (connectionId == null) {
        throw new Error(
          action +
            " skipDevice=" +
            String(skipDeviceCode) +
            ": expected connection log row for user within 10s" +
            " (client_application=" +
            clientApplication +
            "); recentCount=0",
        );
      }

      let events: any[] = [];
      const collectOnce = async () => {
        let evs: any[] = [];
        if (connectionId != null) {
          evs = await raceMs(
            listAuthEventsRecent(probe, 100, connectionId),
            2000,
            [],
          );
        }
        if (evs.length === 0) {
          const recent = await raceMs(listAuthEventsRecent(probe, 200), 2000, []);
          const needles = [
            loginUser.toLowerCase(),
            providerName.toLowerCase(),
            "device code",
            "oauth portal session",
          ];
          evs = (recent || []).filter((ev: any) => {
            const t = String(
              ev.event || ev.EVENT || ev.message || JSON.stringify(ev),
            ).toLowerCase();
            return needles.some((n) => t.indexOf(n) >= 0);
          });
        }
        return evs;
      };

      events = await collectOnce();
      // OFF: brief poll for device-code events only (connection row already required).
      if (!skipDeviceCode && !messagesContainAny(events, DEVICE_CODE_FLOW_EVENT_NEEDLES)) {
        for (let i = 0; i < 3; i++) {
          await sleep(1000);
          events = await collectOnce();
          if (messagesContainAny(events, DEVICE_CODE_FLOW_EVENT_NEEDLES)) {
            break;
          }
        }
      }

      const connectionRows: any[] = await raceMs(
        listConnectionLogForUser(probe, loginUser, 40),
        2000,
        [] as any[],
      );
      const authRows = await raceMs(authProviderRows(probe, loginUser), 2000, []);
      const mfaRows = mamoriMfaEnrollmentRows(authRows || []);

      return {
        action,
        loginUser,
        skipDeviceCode,
        providerConfig,
        loginResult,
        connectionId,
        connectionClientApplication,
        connectionResourceAccessType,
        connectionRows,
        events,
        authProviderRows: authRows || [],
        mfaRows,
      };
      } finally {
        // Cancel in-flight OFF HTTP so Jest has no open handles / Cirro hold.
        if (!skipDeviceCode && abortLogin) {
          try {
            abortLogin();
          } catch (_e) {
            // ignore
          }
          const idx = pendingOffAborts.indexOf(abortLogin);
          if (idx >= 0) {
            pendingOffAborts.splice(idx, 1);
          }
        }
      }
    }

    function expectedClientApplication(action: SkipDeviceAction): string {
      return action === "portal"
        ? PORTAL_LOGIN_APPLICATION
        : HUB_USER_VALIDATION_APPLICATION;
    }

    /** Fail fast on connection-log row (id + client_application). */
    function assertConnectionLogRow(ctx: SkipDeviceLoginContext): void {
      const expectedApp = expectedClientApplication(ctx.action);
      if (ctx.connectionId == null || ctx.connectionId === "") {
        throw new Error(
          ctx.action + ": connection log row missing (connectionId empty)",
        );
      }
      if (!ctx.connectionClientApplication) {
        throw new Error(
          ctx.action +
            ": connection row missing client_application" +
            " (connectionId=" +
            String(ctx.connectionId) +
            ", expected=" +
            expectedApp +
            ")",
        );
      }
      expect(ctx.connectionClientApplication).toBe(expectedApp);
    }

    /** Shared asserts for skip device code ON (portal + validate). */
    function assertSkipDeviceOn(ctx: SkipDeviceLoginContext): void {
      expect(ctx.providerConfig.replace_device_token_workflow.toLowerCase()).toBe(
        "true",
      );
      const msg = loginFailureMessage(ctx.loginResult);
      expect(isApiError(ctx.loginResult)).toBe(true);
      expect(isNoOauthPortalSessionFailure(msg)).toBe(true);
      assertConnectionLogRow(ctx);
      expect(ctx.events.length).toBeGreaterThan(0);
      expect(
        messagesContainAny(ctx.events, [
          "no active oauth portal session",
          "authentication failed via mamori: login failed: no active oauth portal session",
        ]),
      ).toBe(true);
      assertNoMamoriMfaEnrollment(ctx.authProviderRows, ctx.action + " skip ON");
    }

    /** Shared asserts for skip device code OFF (portal + validate). */
    function assertSkipDeviceOff(ctx: SkipDeviceLoginContext): void {
      expect(ctx.providerConfig.replace_device_token_workflow.toLowerCase()).toBe(
        "false",
      );
      assertConnectionLogRow(ctx);
      expect(ctx.events.length).toBeGreaterThan(0);
      expect(
        messagesContainAny(ctx.events, DEVICE_CODE_FLOW_EVENT_NEEDLES),
      ).toBe(true);
      expect(
        messagesContainAny(ctx.events, [
          "no active oauth portal session",
          "looking for oauth portal session",
        ]),
      ).toBe(false);
      assertNoMamoriMfaEnrollment(ctx.authProviderRows, ctx.action + " skip OFF");
    }

    skipDeviceTest(
      "portal login: skip device code true",
      async () => {
        try {
          const ctx = await runSkipDeviceScenario({
            skipDeviceCode: true,
            action: "portal",
          });
          assertSkipDeviceOn(ctx);
        } finally {
          await cleanupSkipDeviceScenario();
        }
      },
      120000,
    );

    skipDeviceTest(
      "portal login: skip device code false",
      async () => {
        try {
          const ctx = await runSkipDeviceScenario({
            skipDeviceCode: false,
            action: "portal",
          });
          assertSkipDeviceOff(ctx);
        } finally {
          await cleanupSkipDeviceScenario();
        }
      },
      120000,
    );

    skipDeviceTest(
      "validate directory user login: skip device code true",
      async () => {
        try {
          const ctx = await runSkipDeviceScenario({
            skipDeviceCode: true,
            action: "validate",
          });
          assertSkipDeviceOn(ctx);
        } finally {
          await cleanupSkipDeviceScenario();
        }
      },
      120000,
    );

    skipDeviceTest(
      "validate directory user login: skip device code false",
      async () => {
        try {
          const ctx = await runSkipDeviceScenario({
            skipDeviceCode: false,
            action: "validate",
          });
          assertSkipDeviceOff(ctx);
        } finally {
          await cleanupSkipDeviceScenario();
        }
      },
      120000,
    );
  },
);
