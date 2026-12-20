import { Router, type IRouter } from "express";
import healthRouter from "./health";
import filesRouter from "./files";
import { convertRouter } from "./convert";
import webrtcRouter from "./webrtc";
import cronRouter from "./cron";

const router: IRouter = Router();

router.use(healthRouter);
router.use(filesRouter);
router.use(convertRouter);
router.use(webrtcRouter);
router.use(cronRouter);

export default router;

