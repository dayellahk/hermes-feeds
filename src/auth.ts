import type { NextFunction, Request, Response } from "express";

export function requireKey(apiKey: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const header = req.header("authorization") || "";
    const bearer = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
    const key = bearer || req.header("x-api-key") || "";
    if (key && key === apiKey) {
      next();
      return;
    }
    res.status(401).json({
      error:
        "Unauthorized. Pass the API key as 'Authorization: Bearer <key>' or 'x-api-key: <key>'. " +
        "The key is printed on server boot and shown in the web UI under Connect."
    });
  };
}
