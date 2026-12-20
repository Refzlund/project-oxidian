package com.uidini.oxidian.companion.vault.install

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.uidini.oxidian.companion.core.Core
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.launch
import java.util.concurrent.TimeUnit

/*
	──────────────────────────────
	   Install your vault: the job
	──────────────────────────────
	The install runs while the app is closed, and resumes after the process is killed or the network drops:
	  • Android 14+: a user-initiated data transfer job (JobScheduler, `setUserInitiated`), with its notification and
	    the download's estimated bytes. Android gives such a job as long as it needs while it makes progress.
	  • below: a long-running WorkManager worker in the foreground (`dataSync`), with the same notification; where
	    Android 12-13 refuse the foreground to an app in the background, without it (JobDecisions.kt).
	Either way it waits for an unmetered network unless the person chose mobile data, and runs again by itself when
	the network comes back (a stopped job is rescheduled; RETRY asks for that too).

	→ KEY: a user-initiated job can only be scheduled while the app is in front: `schedule` is called from the
	  Install tap. Rescheduling after a stop keeps it user-initiated.
	→ KEY: Android can drop the job while the state still says waiting or running (a Force stop drops raw jobs), and
	  `start` refuses an install it thinks is underway. So `resumeStranded` schedules it again at app start (below
	  Android 14, where WorkManager may from the background) and whenever a screen asks for the install state (the app
	  in front); and "Cancel install" (`cancel`) is always a way out.
*/
object InstallJobs {
    private const val TAG = "OxidianCompanion"

    /**
     * The job's id in JobScheduler. On Android 14+ (the only place this raw job exists) WorkManager schedules its jobs in
     * its own namespace (`androidx.work.systemjobscheduler`), so the two can't collide.
     */
    private const val JOB_ID = 4107

    /** WorkManager's unique name for the install below Android 14. */
    private const val WORK = "vault-install"

    /** How often the notification may change while files come down. */
    private const val NOTIFY_MS = 1_000L

    /**
     * @description Schedules the install for the network the person chose.
     * @returns false when Android refused (the app wasn't in front, or the job couldn't be made)
     */
    fun schedule(context: Context, state: InstallState): Boolean {
        val unmetered = neededNetwork(state.network) == NeededNetwork.UNMETERED
        if (Build.VERSION.SDK_INT >= 34) return scheduleUserInitiated(context, unmetered, state.estimate)
        val request = OneTimeWorkRequestBuilder<InstallWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(if (unmetered) NetworkType.UNMETERED else NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(WORK, ExistingWorkPolicy.REPLACE, request)
        return true
    }

    /** @description The user-initiated data transfer job (Android 14+). */
    @RequiresApi(34)
    private fun scheduleUserInitiated(context: Context, unmetered: Boolean, estimate: Long?): Boolean {
        val job = JobInfo.Builder(JOB_ID, ComponentName(context, InstallJobService::class.java))
            .setUserInitiated(true)
            // Kept across a reboot (RECEIVE_BOOT_COMPLETED is declared); a Force stop still drops it (`resumeStranded`).
            .setPersisted(true)
            .setRequiredNetworkType(if (unmetered) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY)
            .setEstimatedNetworkBytes(estimate ?: JobInfo.NETWORK_BYTES_UNKNOWN.toLong(), 0)
            .build()
        return try {
            context.getSystemService(JobScheduler::class.java).schedule(job) == JobScheduler.RESULT_SUCCESS
        } catch (e: RuntimeException) {
            // REPORT: Android refuses a user-initiated job from an app that isn't in front; the screen says to try again.
            Log.e(TAG, "[oxidian-companion] Android refused the vault install's job", e)
            false
        }
    }

    /**
     * @description Whether Android holds the install: its job (Android 14+, a running one included) or unfinished work.
     */
    private fun pending(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= 34) return context.getSystemService(JobScheduler::class.java).getPendingJob(JOB_ID) != null
        return WorkManager.getInstance(context).getWorkInfosForUniqueWork(WORK).get().any { !it.state.isFinished }
    }

    /**
     * @description Schedules again an install the state calls underway whose job Android dropped (`strandedStep`). The
     * state goes back to waiting (a run that was killed isn't running); when Android refuses, it fails with words
     * saying to try again. Blocking (WorkManager's answer): call off the main thread. Never throws (reported).
     * @param inFront - the app is in front (a screen asked for the install state)
     */
    fun resumeStranded(context: Context, inFront: Boolean) {
        try {
            // Asked before the state is read: a job that ends in between leaves a finished state, which needs nothing.
            val held = pending(context)
            val state = InstallFlow.load()
            if (strandedStep(state.phase, held, inFront || Build.VERSION.SDK_INT < 34) != Stranded.SCHEDULE) return
            Log.w(TAG, "[oxidian-companion] the vault install had lost its job; scheduling it again")
            val waiting = InstallFlow.update(context) { if (it.phase == InstallPhase.RUNNING) it.copy(phase = InstallPhase.WAITING) else it }
            if (waiting.phase == InstallPhase.WAITING && !schedule(context, waiting)) {
                InstallFlow.update(context) { it.copy(phase = InstallPhase.FAILED, error = "The install stopped, and Android didn’t let the app start it again. Tap Try again.") }
            }
        } catch (e: Exception) {
            // REPORT: a repair, best-effort (WorkManager's answer, a store write): it must neither keep the install
            // screen from loading nor crash the app's start. The next time the state is asked for, it tries again.
            Log.e(TAG, "[oxidian-companion] checking the vault install for a lost job failed", e)
        }
    }

    /**
     * @description Stops the install: its job or work is cancelled (a run going on is stopped: Android calls its stop),
     * and the progress notification goes. What it already wrote stays; a later install resumes from it.
     */
    fun cancel(context: Context) {
        if (Build.VERSION.SDK_INT >= 34) context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
        else WorkManager.getInstance(context).cancelUniqueWork(WORK)
        InstallNotices.clearProgress(context)
    }

    /**
     * @description A progress callback for the job's notification, changing it at most every second while files come
     * down and at once for anything else (a step done, the end).
     */
    internal fun throttled(show: (InstallState) -> Unit): (InstallState) -> Unit {
        var last = 0L
        var lastStep: Triple<Boolean, Boolean, InstallPhase>? = null
        return { state ->
            val now = System.currentTimeMillis()
            val step = Triple(state.folderDone, state.filesDone, state.phase)
            if (step != lastStep || now - last >= NOTIFY_MS) {
                last = now
                lastStep = step
                show(state)
            }
        }
    }
}

/** The install on Android 14+: a user-initiated data transfer job. */
@RequiresApi(34)
class InstallJobService : JobService() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var work: Job? = null

    /** @description Shows the job's notification at once (Android needs it within seconds), then runs the install. */
    override fun onStartJob(params: JobParameters): Boolean {
        Core.init(this)
        val show = InstallJobs.throttled { state ->
            setNotification(params, InstallNotices.PROGRESS_ID, InstallNotices.progress(this, state), JOB_END_NOTIFICATION_POLICY_REMOVE)
            state.progress?.let { updateTransferredNetworkBytes(params, it.bytesDone, 0) }
        }
        setNotification(params, InstallNotices.PROGRESS_ID, InstallNotices.progress(this, InstallFlow.load()), JOB_END_NOTIFICATION_POLICY_REMOVE)
        work = scope.launch {
            val job = currentCoroutineContext()[Job]
            val outcome = InstallRun.run(this@InstallJobService, { job?.isActive != true }, show)
            // A stopped job was rescheduled by `onStopJob`'s answer; finishing it here too would end that.
            if (job?.isActive == true) jobFinished(params, jobEnd(outcome, stopped = false) == JobEnd.AGAIN)
        }
        return true
    }

    /** @description Android stopped the job (the network went, or it ran out of room): it runs again later. */
    override fun onStopJob(params: JobParameters): Boolean {
        work?.cancel()
        return true
    }
}

/**
 * The install below Android 14: a long-running WorkManager worker, in the foreground when Android allows it
 * (JobDecisions.kt: Android 12 and 13 refuse that to an app in the background).
 */
class InstallWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    /** @description Runs the install; a pause, or a run Android stops, runs again when the network allows. */
    override suspend fun doWork(): Result {
        Core.init(applicationContext)
        val foreground = try {
            setForeground(getForegroundInfo())
            true
        } catch (e: IllegalStateException) {
            // RECOVER: Android 12+ refuses a foreground service to an app in the background (a Wi-Fi wait ended while
            // the app was closed: ForegroundServiceStartNotAllowedException is an IllegalStateException). The run goes
            // on without it, within WorkManager's own time per run; a run stopped there is run again, resuming.
            Log.w(TAG, "[oxidian-companion] the vault install runs without a foreground service this time", e)
            false
        }
        // → GOTCHA: not `coroutineContext`, which here is CoroutineWorker's own (its dispatcher, no Job): every run would
        //   read as cancelled at once.
        val job = currentCoroutineContext()[Job]
        val show = InstallJobs.throttled {
            if (workerNotice(foreground, it.phase, ended = false) == NoticeStep.SHOW) InstallNotices.showProgress(applicationContext, it)
        }
        try {
            val outcome = InstallRun.run(applicationContext, { job?.isActive != true }, show)
            return if (jobEnd(outcome, isStopped) == JobEnd.AGAIN) Result.retry() else Result.success()
        } finally {
            // A notification this worker posted itself never outlives the run (the service's goes with the service).
            if (workerNotice(foreground, InstallFlow.load().phase, ended = true) == NoticeStep.CLEAR) InstallNotices.clearProgress(applicationContext)
        }
    }

    /** @description The foreground notification: the install's progress. */
    override suspend fun getForegroundInfo(): ForegroundInfo {
        val notification = InstallNotices.progress(applicationContext, InstallFlow.load())
        return if (Build.VERSION.SDK_INT >= 29) ForegroundInfo(InstallNotices.PROGRESS_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else ForegroundInfo(InstallNotices.PROGRESS_ID, notification)
    }

    private companion object {
        const val TAG = "OxidianCompanion"
    }
}
