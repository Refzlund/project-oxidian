package com.uidini.oxidian.companion.vault.install

import com.uidini.oxidian.companion.core.ApiError
import com.uidini.oxidian.companion.core.CompanionException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** The job's edges: what runs again, what stops for the person, and what becomes of the progress notification. */
class JobDecisionsTest {
    @Test
    fun aStoppedOrPausedRunRunsAgainAndAFinishedOneDoesnt() {
        assertEquals(JobEnd.AGAIN, jobEnd(RunOutcome.RETRY, stopped = false))
        // Android stopped it (Wi-Fi gone, its time used up): whatever the run made of that, it runs again.
        assertEquals(JobEnd.AGAIN, jobEnd(RunOutcome.FAILED, stopped = true))
        assertEquals(JobEnd.AGAIN, jobEnd(RunOutcome.DONE, stopped = true))
        assertEquals(JobEnd.FINISHED, jobEnd(RunOutcome.DONE, stopped = false))
        assertEquals("failed: the person starts it again from the screen", JobEnd.FINISHED, jobEnd(RunOutcome.FAILED, stopped = false))
    }

    @Test
    fun withoutTheForegroundServiceTheWorkersOwnNotificationNeverOutlivesTheRun() {
        // Android 12-13 refused the foreground: the worker shows progress itself, and takes it away at the end.
        assertEquals(NoticeStep.SHOW, workerNotice(foreground = false, phase = InstallPhase.RUNNING, ended = false))
        for (phase in InstallPhase.entries) assertEquals(phase.word, NoticeStep.CLEAR, workerNotice(foreground = false, phase = phase, ended = true))
        // In the foreground the service's notification goes with the service.
        assertEquals(NoticeStep.SHOW, workerNotice(foreground = true, phase = InstallPhase.RUNNING, ended = false))
        assertEquals(NoticeStep.KEEP, workerNotice(foreground = true, phase = InstallPhase.WAITING, ended = true))
        // A run that paused posts nothing more while it winds down (an ongoing notice with no job behind it).
        assertEquals(NoticeStep.KEEP, workerNotice(foreground = false, phase = InstallPhase.WAITING, ended = false))
        assertEquals(NoticeStep.KEEP, workerNotice(foreground = false, phase = InstallPhase.DONE, ended = false))
    }

    @Test
    fun theConnectionGoingIsAPauseAndARefusalIsAStop() {
        assertTrue(pausesRun(InstallOffline(), cancelled = false))
        assertTrue(pausesRun(ApiError("offline", 0), cancelled = false))
        assertTrue(pausesRun(ApiError("server-error", 503), cancelled = false))
        assertTrue(pausesRun(ApiError("rate-limited", 429), cancelled = false))
        assertTrue(pausesRun(CompanionException("offline", "x"), cancelled = false))
        assertTrue("stopped by Android: whatever it threw", pausesRun(IOException("the stream closed"), cancelled = true))
        assertFalse(pausesRun(ApiError("invite-used", 409), cancelled = false))
        assertFalse(pausesRun(ApiError("revoked", 403), cancelled = false))
        assertFalse(pausesRun(CompanionException("vault-missing", "x"), cancelled = false))
        assertFalse("the storage refused: the person picks the folder again", pausesRun(SecurityException("gone"), cancelled = false))
    }

    @Test
    fun aSpentCodeSaysToTryAgainWhichMakesANewOne() {
        assertTrue(refusalWords(ApiError("invite-used", 409)).contains("Try again"))
        assertTrue(refusalWords(ApiError("revoked", 403)).contains("Pair the app again"))
        assertTrue(refusalWords(ApiError("teapot", 418)).contains("teapot"))
    }

    @Test
    fun anUnderwayInstallWithoutItsJobIsScheduledAgainWhereAndroidAllows() {
        // A reboot or a Force stop dropped the job: the state still says waiting or running.
        assertEquals(Stranded.SCHEDULE, strandedStep(InstallPhase.WAITING, pending = false, mayScheduleNow = true))
        assertEquals("a run killed with its process", Stranded.SCHEDULE, strandedStep(InstallPhase.RUNNING, pending = false, mayScheduleNow = true))
        // Android 14+ in the background (app start from a widget): only once the app is in front.
        assertEquals(Stranded.LATER, strandedStep(InstallPhase.WAITING, pending = false, mayScheduleNow = false))
        // The job is there (waiting for Wi-Fi, or running now): nothing, or it would run twice.
        assertEquals(Stranded.NONE, strandedStep(InstallPhase.WAITING, pending = true, mayScheduleNow = true))
        assertEquals(Stranded.NONE, strandedStep(InstallPhase.RUNNING, pending = true, mayScheduleNow = true))
        // Not underway: nothing to resume.
        for (phase in listOf(InstallPhase.IDLE, InstallPhase.CONFIRM, InstallPhase.DONE, InstallPhase.FAILED)) {
            assertEquals(phase.name, Stranded.NONE, strandedStep(phase, pending = false, mayScheduleNow = true))
        }
    }

    @Test
    fun aRunMakesItsLastWritesOnlyWhileRunningAndPairedAsWhenItBegan() {
        assertTrue(mayFinish(InstallPhase.RUNNING, "d1", "d1"))
        // Cancel install: back to the confirm step under the run.
        assertFalse(mayFinish(InstallPhase.CONFIRM, "d1", "d1"))
        // Unpaired (the store cleared: idle, no pairing), or paired again since (a new device id).
        assertFalse(mayFinish(InstallPhase.IDLE, "d1", null))
        assertFalse(mayFinish(InstallPhase.RUNNING, "d1", null))
        assertFalse(mayFinish(InstallPhase.RUNNING, "d1", "d2"))
        for (phase in listOf(InstallPhase.WAITING, InstallPhase.DONE, InstallPhase.FAILED)) {
            assertFalse(phase.name, mayFinish(phase, "d1", "d1"))
        }
    }
}
