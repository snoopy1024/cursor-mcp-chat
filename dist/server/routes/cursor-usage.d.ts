import express from 'express';
import { CursorUsageClient } from '../cursor-usage.js';
export declare const cursorUsageLocalOnly: express.RequestHandler;
export declare function registerCursorUsageRoutes(app: express.Application, client?: CursorUsageClient): void;
