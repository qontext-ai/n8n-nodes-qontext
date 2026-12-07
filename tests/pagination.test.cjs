const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { after, test } = require("node:test");

// n8n initializes instance settings when it constructs an execution context.
// Keep the real user's configuration out of the test environment.
const userFolder = mkdtempSync(join(tmpdir(), "qontext-pagination-test-"));
process.env.N8N_USER_FOLDER = userFolder;
process.env.N8N_ENCRYPTION_KEY = "qontext-pagination-test-only";
after(() => rmSync(userFolder, { recursive: true, force: true }));

const { Workflow } = require("n8n-workflow");
const { RoutingNode } = require("n8n-core/dist/execution-engine/routing-node");
const { Qontext } = require("../dist/nodes/Qontext/Qontext.node");

// Execute n8n's routing, expressions and postReceive processing. Only the HTTP
// boundary is replaced. The request budget belongs to the test, not the node.
function execution(parameters, respond, items = [{ json: {} }]) {
  const nodeType = new Qontext();
  const node = {
    id: "qontext-test",
    name: "Qontext",
    type: "qontext",
    typeVersion: 1,
    position: [0, 0],
    parameters: {
      resource: "file",
      operation: "getAll",
      returnAll: true,
      simplify: true,
      filterBy: "none",
      ...parameters,
    },
  };
  const workflow = new Workflow({
    nodes: [node],
    connections: {},
    active: false,
    nodeTypes: { getByNameAndVersion: () => nodeType },
  });
  const context = {
    node,
    nodeType,
    workflow,
    mode: "manual",
    runIndex: 0,
    connectionInputData: items,
    inputData: { main: [items] },
    runExecutionData: { resultData: { runData: {} } },
    executeData: { data: { main: [items] }, node, source: null },
    additionalData: {},
    getExecutionCancelSignal: () => undefined,
    getNodeParameter: () => ({}),
  };
  const routing = new RoutingNode(context, nodeType, {
    type: "qontextApi",
    data: { baseUrl: "https://mock.invalid", xApiKey: "test-only" },
  });
  const requests = [];
  routing.rawRoutingRequest = async (single, requestData) => {
    const request = structuredClone(requestData.options);
    requests.push({ ...request, itemIndex: single.getItemIndex() });
    assert.ok(
      requests.length <= 12,
      "test request budget exhausted: pagination did not terminate",
    );
    return {
      body: await respond(request, single.getItemIndex()),
      headers: {},
      statusCode: 200,
    };
  };
  return { run: () => routing.runNode(), requests };
}

const page = (nextCursor, data = []) => ({
  object: "list",
  url: "/v1/files",
  hasMore: nextCursor !== null,
  nextCursor,
  data,
});

for (const resource of ["file", "folder"]) {
  for (const simplify of [true, false]) {
    test(`${resource}, simplify=${simplify}: rejects a repeated cursor even when page data changes`, async () => {
      let index = 0;
      const run = execution({ resource, simplify }, () =>
        page("c_repeat", [{ id: `item_${index++}` }]),
      );
      await assert.rejects(run.run(), /repeated.*cursor/i);
      assert.equal(run.requests.length, 2);
    });

    test(`${resource}, simplify=${simplify}: rejects a cursor cycle`, async () => {
      let index = 0;
      const run = execution({ resource, simplify }, () =>
        page(["c_a", "c_b", "c_a"][index++ % 3]),
      );
      await assert.rejects(run.run(), /repeated.*cursor/i);
      assert.equal(run.requests.length, 3);
    });

    test(`${resource}, simplify=${simplify}: follows consecutive empty and short pages to completion`, async () => {
      const pages = [
        page("c_a"),
        page("c_b"),
        page("c_c", [{ id: "first" }]),
        page(null, [{ id: "last" }]),
      ];
      let index = 0;
      const run = execution({ resource, simplify }, () => pages[index++]);
      const [output] = await run.run();
      assert.deepEqual(
        output.map((item) => item.json),
        simplify ? [{ id: "first" }, { id: "last" }] : pages,
      );
      assert.deepEqual(
        run.requests.map((request) => request.qs.cursor),
        [undefined, "c_a", "c_b", "c_c"],
      );
    });
  }

  for (const nextCursor of [undefined, null, "", 42, {}, []]) {
    test(`${resource}: rejects hasMore=true with invalid nextCursor=${JSON.stringify(nextCursor)}`, async () => {
      const run = execution({ resource }, () => ({
        ...page(null),
        hasMore: true,
        nextCursor,
      }));
      await assert.rejects(run.run(), /missing or invalid.*cursor/i);
      assert.equal(run.requests.length, 1);
    });
  }

  test(`${resource}: hasMore=false stops even if a stale cursor remains`, async () => {
    let index = 0;
    const run = execution({ resource }, () => ({
      ...page("c_a", [{ id: ++index }]),
      hasMore: index === 1,
    }));
    assert.equal((await run.run())[0].length, 2);
    assert.equal(run.requests.length, 2);
  });

  for (const simplify of [true, false]) {
    test(`${resource}, simplify=${simplify}: Return All off sends one manual page and preserves Limit`, async () => {
      const body = page("c_next", [{ id: "a" }, { id: "b" }, { id: "c" }]);
      const run = execution(
        { resource, simplify, returnAll: false, limit: 2, cursor: "c_resume" },
        () => body,
      );
      assert.deepEqual(
        (await run.run())[0].map((item) => item.json),
        simplify ? body.data.slice(0, 2) : [body],
      );
      assert.equal(run.requests.length, 1);
      assert.equal(run.requests[0].qs.cursor, "c_resume");
      assert.equal(run.requests[0].qs.limit, 2);
    });
  }

  for (const [filterBy, parameters, query] of [
    ["none", {}, {}],
    [
      "pathPrefix",
      { pathPrefix: "/support & policies" },
      { path_prefix: "/support & policies" },
    ],
    [
      resource === "file" ? "folderId" : "parentId",
      {
        [resource === "file" ? "folderId" : "parentId"]: {
          __rl: true,
          mode: "id",
          value: "dir_9f2k1x8b3m7q0v",
        },
      },
      { parent_id: "dir_9f2k1x8b3m7q0v" },
    ],
  ]) {
    test(`${resource}: preserves ${filterBy} across pages and ignores hidden stale parameters`, async () => {
      let index = 0;
      const run = execution(
        {
          resource,
          filterBy,
          path: "/stale.md",
          pathPrefix: "/stale",
          limit: 1,
          cursor: "c_stale",
          ...parameters,
        },
        () => page(++index < 3 ? `c_${index}` : null),
      );
      await run.run();
      assert.equal(run.requests.length, 3);
      for (const [pageIndex, request] of run.requests.entries()) {
        const defined = Object.fromEntries(
          Object.entries(request.qs).filter(([, value]) => value !== undefined),
        );
        assert.deepEqual(defined, {
          ...query,
          ...(pageIndex ? { cursor: `c_${pageIndex}` } : {}),
        });
      }
    });
  }

  test(`${resource}: an exact path is a single page and never receives a stale cursor`, async () => {
    const path = resource === "file" ? "/support/refunds.md" : "/support";
    const run = execution(
      { resource, filterBy: "path", path, cursor: "c_stale" },
      () => page(null),
    );
    await run.run();
    assert.equal(run.requests.length, 1);
    assert.equal(run.requests[0].qs.path, path);
    assert.equal(run.requests[0].qs.cursor, undefined);
  });
}

test("cursor history is isolated between input items and workflow executions", async () => {
  for (let executionIndex = 0; executionIndex < 2; executionIndex++) {
    const calls = [0, 0];
    const run = execution(
      { filterBy: "pathPrefix", pathPrefix: "={{ $json.prefix }}" },
      (_, itemIndex) =>
        page(++calls[itemIndex] === 1 ? "c_shared" : null, [
          { id: `${itemIndex}_${calls[itemIndex]}` },
        ]),
      [{ json: { prefix: "/a" } }, { json: { prefix: "/b" } }],
    );
    assert.equal((await run.run())[0].length, 4);
    for (const itemIndex of [0, 1]) {
      const requests = run.requests.filter(
        (request) => request.itemIndex === itemIndex,
      );
      assert.deepEqual(
        requests.map((request) => request.qs.cursor),
        [undefined, "c_shared"],
      );
      assert.ok(
        requests.every(
          (request) =>
            request.qs.path_prefix === (itemIndex === 0 ? "/a" : "/b"),
        ),
      );
    }
  }
});

test("an invalid/expired cursor error is propagated without retrying or restarting the query", async () => {
  let index = 0;
  const run = execution({}, () => {
    if (index++ === 0) return page("c_expired");
    throw Object.assign(
      new Error("invalid_cursor: start again from the first page"),
      { statusCode: 400 },
    );
  });
  await assert.rejects(run.run(), /invalid_cursor/);
  assert.deepEqual(
    run.requests.map((request) => request.qs.cursor),
    [undefined, "c_expired"],
  );
});
