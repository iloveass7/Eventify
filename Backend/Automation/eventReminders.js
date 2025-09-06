import cron from "node-cron";
import Event from "../Schema/eventSchema.js";
import createNotification from "../Utils/createNotification.js";

export const scheduleEventReminders = () => {
  // Run every 15 minutes
  cron.schedule("*/15 * * * *", async () => {
    const now = new Date();
    const oneHourFromNow = new Date(now.getTime() + 60 * 60 * 1000);

    // --- 1. Find events starting in the next hour ---
    const upcomingEvents = await Event.find({
      startTime: { $gt: now, $lte: oneHourFromNow },
      "remindersSent.oneHour": false,
    }).select("name attendees");

    for (const event of upcomingEvents) {
      const message = `Reminder: Your event "${event.name}" starts in about an hour!`;
      for (const userId of event.attendees) {
        await createNotification(userId, message, `/event/${event._id}`);
      }
      // Mark reminders as sent to prevent duplicates
      await Event.updateOne(
        { _id: event._id },
        { "remindersSent.oneHour": true }
      );
    }

    // --- 2. Find events starting now ---
    const startingEvents = await Event.find({
      startTime: { $lte: now },
      endTime: { $gt: now },
      "remindersSent.eventStart": false,
    }).select("name attendees");

    for (const event of startingEvents) {
      const message = `Your event "${event.name}" is starting now!`;
      for (const userId of event.attendees) {
        await createNotification(userId, message, `/event/${event._id}`);
      }
      await Event.updateOne(
        { _id: event._id },
        { "remindersSent.eventStart": true }
      );
    }
  });
};
