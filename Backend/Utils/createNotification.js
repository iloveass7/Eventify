import Notification from "../Schema/notificationSchema.js";

const createNotification = async (userId, message, link = null) => {
  try {
    if (!userId) return;
    await Notification.create({
      user: userId,
      message,
      link,
    });
  } catch (error) {
    // Log the error but don't crash the main operation
    console.error("Failed to create notification:", error);
  }
};

export default createNotification;
