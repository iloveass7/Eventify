import { catchAsyncError } from "../Middleware/catchAsyncError.js";
import Notification from "../Schema/notificationSchema.js";

export const getMyNotifications = catchAsyncError(async (req, res, next) => {
  const notifications = await Notification.find({ user: req.user._id }).sort({
    createdAt: -1,
  });
  res.status(200).json({ success: true, notifications });
});

export const markAllAsRead = catchAsyncError(async (req, res, next) => {
  await Notification.updateMany(
    { user: req.user._id, isRead: false },
    { isRead: true }
  );
  res
    .status(200)
    .json({ success: true, message: "All notifications marked as read." });
});
