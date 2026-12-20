package com.uidini.oxidian.companion.vault.install

/*
	──────────────────────────────
	   The job's decisions
	──────────────────────────────
	What the install's job does at its edges, apart from Android so `JobDecisionsTest` checks it: whether a run ends for
	good or runs again, and what becomes of the progress notification.

	→ KEY: below Android 14 the job is a WorkManager worker that asks to run in the foreground. Android 12 and 13 refuse
	  that to an app in the background (`ForegroundServiceStartNotAllowedException`), which is exactly when a Wi-Fi wait
	  ends. The worker then runs WITHOUT the foreground service: within WorkManager's own time per run, with a progress
	  notification of its own that it clears when the run ends, and a run Android stops is simply run again, resuming
	  from the seed.
*/

/** What the worker does with the progress notification. */
enum class NoticeStep {
    /** Post (or update) it. */
    SHOW,

    /** Take it away: a notification the worker posted itself must not outlive its run. */
    CLEAR,

    /** Leave it: the foreground service owns it (WorkManager takes it away with the service), or nothing changed. */
    KEEP,
}

/**
 * @description What becomes of the progress notification.
 * @param foreground - the worker runs as a foreground service (Android allowed it)
 * @param phase - the install's phase now
 * @param ended - the run has ended (done, failed, paused or stopped by Android)
 */
fun workerNotice(foreground: Boolean, phase: InstallPhase, ended: Boolean): NoticeStep = when {
    ended -> if (foreground) NoticeStep.KEEP else NoticeStep.CLEAR
    phase == InstallPhase.RUNNING -> NoticeStep.SHOW
    else -> NoticeStep.KEEP
}

/** How the job reports a run's end to Android. */
enum class JobEnd {
    /** Finished for good (installed, or failed with words for the person, who starts it again). */
    FINISHED,

    /** Run again when the network allows: the next run resumes. */
    AGAIN,
}

/**
 * @description How a run's end is reported: a pause, or a run Android stopped (Wi-Fi gone, its time used up), runs
 * again; a done or failed install doesn't.
 * @param stopped - Android stopped the run (then its outcome, read as cancelled, is a pause too)
 */
fun jobEnd(outcome: RunOutcome, stopped: Boolean): JobEnd = if (stopped || outcome == RunOutcome.RETRY) JobEnd.AGAIN else JobEnd.FINISHED

/** What to do about an install the state says is underway, when the app starts or the install screen opens. */
enum class Stranded {
    /** Nothing: not underway, or its job or work is still there. */
    NONE,

    /** Schedule it again: the state says waiting or running, and Android holds no job for it (a reboot, a Force stop). */
    SCHEDULE,

    /** The same, but not now: Android 14+ takes a user-initiated job only while the app is in front. */
    LATER,
}

/**
 * @description Whether an install the state calls underway has lost its job, and whether it can be scheduled again now.
 * @param pending - Android holds the install's job (JobScheduler) or unfinished work (WorkManager)
 * @param mayScheduleNow - the app is in front, or the install runs as WorkManager work (below Android 14), which may be
 *   scheduled from the background
 */
fun strandedStep(phase: InstallPhase, pending: Boolean, mayScheduleNow: Boolean): Stranded = when {
    phase != InstallPhase.WAITING && phase != InstallPhase.RUNNING -> Stranded.NONE
    pending -> Stranded.NONE
    mayScheduleNow -> Stranded.SCHEDULE
    else -> Stranded.LATER
}

/**
 * @description Whether a run may make its last writes (the join file, the vault recorded as the phone's own): only while
 * the install is still running ("Cancel install" or an unpair didn't end it under the run) and the phone is still paired
 * as it was when the run began.
 * @param runDevice - the pairing's device id when the run began
 * @param nowDevice - the pairing's device id now; null when unpaired
 */
fun mayFinish(phase: InstallPhase, runDevice: String, nowDevice: String?): Boolean = phase == InstallPhase.RUNNING && nowDevice == runDevice
