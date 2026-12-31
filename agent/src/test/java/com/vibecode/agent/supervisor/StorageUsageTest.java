package com.vibecode.agent.supervisor;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * fg-180 FR1/FR3/NFR1: bounded host metric parsing, free byte/inode accuracy and
 * graceful degradation when df is unavailable, invalid or interrupted.
 */
class StorageUsageTest {

    private static final String DISK = """
        Filesystem     1024-blocks     Used Available Capacity Mounted on
        /dev/sda1        100000000 42000000  58000000      42% /repos
        """;

    private static final String INODES = """
        Filesystem       Inodes  IUsed   IFree IUse% Mounted on
        /dev/sda1      10000000 1700000 8300000   17% /repos
        """;

    @TempDir
    Path tempDir;

    @Test
    void parsesAccurateFreeBytesAndFreeInodes() {
        StorageUsage usage = StorageUsage.sample(tempDir, (root, inodes) ->
            inodes ? INODES : DISK);

        assertTrue(usage.available());
        assertTrue(usage.diskAvailable());
        assertTrue(usage.inodeAvailable());
        assertEquals(42.0, usage.diskPct());
        assertEquals(17.0, usage.inodePct());
        assertEquals(58_000_000L * 1024L, usage.freeBytes());
        assertEquals(8_300_000L, usage.freeInodes());
        assertEquals(null, usage.warning());
    }

    @Test
    void degradesWhenDfIsUnavailableWithoutThrowing() {
        StorageUsage usage = StorageUsage.sample(tempDir, (root, inodes) -> {
            throw new IOException("secret ghp_abcdefghijklmnopqrstuvwxyz012345");
        });

        assertFalse(usage.available());
        assertFalse(usage.diskAvailable());
        assertFalse(usage.inodeAvailable());
        assertEquals(StorageUsage.UNKNOWN, usage.freeBytes());
        assertEquals(StorageUsage.UNKNOWN, usage.freeInodes());
        assertNotNull(usage.warning());
        assertTrue(usage.warning().contains("df unavailable"));
        assertFalse(usage.warning().contains("ghp_"),
            "probe warnings never echo command/exception output");
    }

    @Test
    void reportsTimeoutsAndInvalidOutput() {
        StorageUsage timedOut = StorageUsage.sample(tempDir, (root, inodes) -> {
            throw new IOException("timeout");
        });
        assertFalse(timedOut.available());
        assertTrue(timedOut.warning().contains("timed out"));

        StorageUsage invalid = StorageUsage.sample(tempDir, (root, inodes) ->
            inodes ? "only a header" : "bad output");
        assertFalse(invalid.available());
        assertTrue(invalid.warning().contains("disk") || invalid.warning().contains("inodes"));
    }

    @Test
    void restoresInterruptStatusWhenDfIsInterrupted() {
        try {
            StorageUsage usage = StorageUsage.sample(tempDir, (root, inodes) -> {
                throw new InterruptedException("stop");
            });
            assertFalse(usage.available());
            assertTrue(usage.warning().contains("interrupted"));
            assertTrue(Thread.currentThread().isInterrupted());
        } finally {
            Thread.interrupted();
        }
    }

    @Test
    void samplesAnExistingAncestorForANotYetCreatedRoot() throws Exception {
        Path missing = tempDir.resolve("a/b/c/repos");
        AtomicReference<Path> probed = new AtomicReference<>();
        StorageUsage usage = StorageUsage.sample(missing, (root, inodes) -> {
            probed.set(root);
            return inodes ? INODES : DISK;
        });

        assertTrue(usage.available());
        assertNotNull(probed.get());
        assertEquals(tempDir.toAbsolutePath().normalize(), probed.get());
        assertEquals(42.0, usage.diskPct());
    }

    @Test
    void rejectsOutOfRangeOrPartialDfOutput() {
        StorageUsage.Probe badPct = StorageUsage.parse("""
            Filesystem 1024-blocks Used Available Capacity Mounted on
            /dev/sda1 100 10 90 140% /repos
            """, false);
        assertFalse(badPct.available());

        StorageUsage.Probe tooShort = StorageUsage.parse("""
            Filesystem 1024-blocks Used Available Capacity Mounted on
            /dev/sda1 100 10
            """, true);
        assertFalse(tooShort.available());

        StorageUsage.Probe negative = StorageUsage.parse("""
            Filesystem 1024-blocks Used Available Capacity Mounted on
            /dev/sda1 100 10 -5 10% /repos
            """, false);
        assertFalse(negative.available());
    }

    @Test
    void keepsTheTwoArgumentBackwardCompatibleConstructor() {
        StorageUsage legacy = new StorageUsage(70.0, 5.0);
        assertTrue(legacy.available());
        assertEquals(70.0, legacy.diskPct());
        assertEquals(5.0, legacy.inodePct());
        assertEquals(StorageUsage.UNKNOWN, legacy.freeBytes());
    }
}
