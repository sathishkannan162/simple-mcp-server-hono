import {
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPTransport } from "@hono/mcp";
import { Hono } from "hono";
import { cors } from "hono/cors";
import pg from "pg";
import z from "zod";

type Bindings = {
  DATABASE_URL: string;
};

const app = new Hono<{ Bindings: Bindings }>();
app.use("*", cors());
app.get("/", (c) => {
  return c.text("Hello Hono!");
});

const getClient = async (dbUrl: string) => {
  const DATABASE_URL = dbUrl;
  const pool = new pg.Pool({
    connectionString: DATABASE_URL,
  });
  const client = await pool.connect().catch((err) => {
    console.log("db connect err", err);
    throw err;
  });
  return client;
};
const SCHEMA_PATH = "schema";

const getServer = (DATABASE_URL: string) => {
  const server = new McpServer({
    name: "mcp-postgres-reader-server",
    version: "1.0.0",
  });

  // @ts-expect-error types bad.
  server.registerResource(
    "Table Schema",
    new ResourceTemplate("table://{tableName}/schema", {
      list: async () => {
        const client = await getClient(DATABASE_URL);
        try {
          const result = await client.query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
          );

          return {
            resources: result.rows.map((row: any) => {
              const tableName = row.table_name;
              return {
                uri: `table://${tableName}/schema`,
                mimeType: "application/json",
                name: `"${tableName}" database schema`,
              };
            }),
          };
        } catch (err) {
          console.error("err", err);
          throw err;
        } finally {
          client.release();
        }
      },
    }) as unknown as string,
    {
      title: "Table schemas",
      description: "Individual Table Schema",
    },
    async (uri, { tableName }: { tableName: string }) => {
      const pathComponents = uri.href.split("/");
      const schema = pathComponents.pop();
      console.log("table", tableName);

      if (schema !== SCHEMA_PATH) {
        throw new Error("Invalid resource URI");
      }

      const client = await getClient(DATABASE_URL);
      try {
        const result = await client.query(
          "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1",
          [tableName]
        );

        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/json",
              text: JSON.stringify(result.rows, null, 2),
            },
          ],
        };
      } finally {
        client.release();
      }
    }
  );

  // Add an addition tool
  server.registerTool(
    "execute-read-queries",
    {
      title: "Query Runner",
      description: "Runs a read-only query in postgres",
      inputSchema: {
        sql: z.string().describe("Read-only query"),
      },
      outputSchema: { result: z.array(z.any()) },
    },
    async ({ sql }) => {
      const client = await getClient(DATABASE_URL);

      try {
        await client.query("BEGIN TRANSACTION READ ONLY");
        const result = await client.query(sql);
        console.log(result.rows, "result");
        const output = { result: result.rows };
        return {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
          isError: false,
          structuredContent: output,
        };
      } finally {
        client
          .query("ROLLBACK")
          .catch((error) =>
            console.warn("Could not roll back transaction:", error)
          );
        client.release();
      }
    }
  );

  return server;
};

// Create an MCP server
app.all("/mcp", async (c) => {
  const transport = new StreamableHTTPTransport();
  const DATABASE_URL = c.env.DATABASE_URL;
  const server = getServer(DATABASE_URL);

  await server.connect(transport);
  return transport.handleRequest(c);
});

export default app;
