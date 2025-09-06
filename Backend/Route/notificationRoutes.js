import express from "express";
import {
  getMyNotifications,
  markAllAsRead,
} from "../Controller/notificationController.js";
import { isAuthenticated } from "../Middleware/auth.js";

const router = express.Router();

// All routes here require a logged-in user
router.use(isAuthenticated);

router.route("/").get(getMyNotifications);
router.route("/read-all").patch(markAllAsRead);

export default router;
