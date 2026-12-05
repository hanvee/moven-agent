import type { Express } from "express";
import type { Server } from "node:http";

/** Start listening, or fail with a message that says what to change if the port is taken. */
export function listenOrExplain(app: Express, port: number, envName: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const explain = (error: NodeJS.ErrnoException) => {
      if (error.code === "EADDRINUSE") {
        reject(
          new Error(
            `Port ${port} is already in use. Stop the other process or set ${envName} to a free port, for example ${envName}=${port + 1}.`,
          ),
        );
        return;
      }
      reject(error);
    };
    // Express 5 passes a listen error to this callback. Older versions emit "error".
    const server = app.listen(port, (error?: Error) => {
      if (error) {
        explain(error as NodeJS.ErrnoException);
        return;
      }
      resolve(server);
    });
    server.once("error", explain);
  });
}
