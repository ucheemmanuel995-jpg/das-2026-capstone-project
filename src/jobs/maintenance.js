// The housekeeping job: expire unpaid holds, expire waitlist offers, and make sure every free seat in a
// tier with a line has been offered. It is a plain function so tests call it directly with a fake clock;
// only the server starts the timer (startMaintenance).

export function createMaintenance(seatService, repository) {
  return {
    async run() {
      const expiredBookings = await seatService.expireStaleBookings();
      const expiredOffers = await seatService.expireStaleOffers();
      // Seats freed above go to the line. Also offer in every tier that has a line, in case an earlier run was cut short.
      const tierIds = [...expiredBookings.map((b) => b.tierId), ...expiredOffers.map((e) => e.tierId), ...(await repository.waitlist.listTiersWithWaiting())];
      const offers = await seatService.offerFreedSeats(tierIds);
      return { expiredBookings: expiredBookings.length, expiredOffers: expiredOffers.length, offersMade: offers.length };
    },
  };
}

// Runs `job.run()` every `seconds` seconds. A failed run is logged and the next one still happens.
// The timer is unref'd so it never keeps the process alive; call the returned function to stop it.
export function startMaintenance(job, seconds, log = console) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // never overlap two runs
    running = true;
    try {
      await job.run();
    } catch (error) {
      log.error(`Maintenance run failed: ${error.message}`);
    } finally {
      running = false;
    }
  }, seconds * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
