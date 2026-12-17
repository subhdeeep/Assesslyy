import { query, pool } from '../config/db.js';
import { finalizeSubmission } from './submission.service.js';
import { sendMail, isEmailConfigured } from './email.service.js';
import { cleanupStalePendingAccounts } from './pending-account.service.js';
import { acquireSchedulerLock } from './scheduler-lock.service.js';
import { logOperationalError } from '../utils/production-config.js';
import { downloadObject, removeObject, uploadObject, verifyObject } from './storage.service.js';
import { runTeacherPdfCleanup } from './teacher-pdf-cleanup.service.js';

let scheduledJobsRunning = false;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

async function deliverDeadlineReminderEmail(item) {
  const notificationId = item?.notificationId ?? item?.notification_id;

  // Never pass an undefined notification ID to mysql2.
  if (notificationId == null || !item?.email || !isEmailConfigured()) return;

  try {
    const subject = `Assessly deadline reminder: ${item.title}`;
    const text = `${item.title} is due soon. Deadline: ${item.deadlineText}. Please sign in to Assessly to complete your assessment.`;
    const html = `<p><strong>${escapeHtml(item.title)}</strong> is due soon.</p><p>Deadline: ${escapeHtml(item.deadlineText)}</p><p>Please sign in to Assessly to complete your assessment.</p>`;

    await sendMail({ to: item.email, subject, text, html });
    await query(
      'UPDATE notifications SET email_sent_at=NOW(),email_error=NULL WHERE id=?',
      [notificationId]
    );
  } catch (error) {
    try {
      await query(
        'UPDATE notifications SET email_error=? WHERE id=?',
        [String(error?.message || 'Email delivery failed.').slice(0, 500), notificationId]
      );
    } catch (updateError) {
      logOperationalError('deadline_email_status_update_failure', updateError, {
        notificationId
      });
    }

    logOperationalError('deadline_email_failure', error, { notificationId });
  }
}

export async function runScheduledJobs() {
  if (scheduledJobsRunning) return;
  scheduledJobsRunning = true;

  let lockConnection;
  let releaseSchedulerLock;

  try {
    lockConnection = await pool.getConnection();
    releaseSchedulerLock = await acquireSchedulerLock(lockConnection);
    if (!releaseSchedulerLock) return;

    try {
      const cleanup = await cleanupStalePendingAccounts();
      if (cleanup.deleted) {
        console.log(`[Auth cleanup] Removed ${cleanup.deleted} stale unverified pending account(s).`);
      }
    } catch (error) {
      logOperationalError('pending_account_cleanup_failure', error);
    }

    try {
      const pdfCleanup = await runTeacherPdfCleanup({
        query,
        pool,
        verifyObject,
        downloadObject,
        removeObject,
        restoreObject: (key, bytes, mimeType) => uploadObject(key, bytes, mimeType)
      });
      const removed = pdfCleanup.filter((result) => result.deleted).length;
      if (removed) {
        console.log(`[PDF cleanup] Removed ${removed} safely expired teacher PDF source(s).`);
      }
    } catch (error) {
      logOperationalError('teacher_pdf_cleanup_failure', error);
    }

    // Keep the assessment lifecycle consistent with its configured schedule.
    await query(
      "UPDATE assessments SET status='active' WHERE status='published' AND (start_at IS NULL OR start_at<=NOW()) AND (deadline IS NULL OR deadline>NOW())"
    );
    await query(
      "UPDATE assessments SET status='closed' WHERE status IN ('published','active') AND deadline IS NOT NULL AND deadline<=NOW()"
    );

    // Server-side auto-submit: do not rely on a browser timer.
    const expired = await query(`
      SELECT s.id
      FROM submissions s
      JOIN assessments a ON a.id=s.assessment_id
      WHERE s.status='in_progress'
        AND (
          (
            s.deadline_override=1
            AND s.deadline_at IS NOT NULL
            AND s.deadline_at<=NOW()
          )
          OR (
            s.deadline_override<>1
            AND a.duration_minutes IS NOT NULL
            AND a.duration_minutes>0
            AND DATE_ADD(s.started_at, INTERVAL a.duration_minutes MINUTE)<=NOW()
          )
          OR (
            s.deadline_override<>1
            AND (a.duration_minutes IS NULL OR a.duration_minutes<=0)
            AND COALESCE(s.deadline_at,a.deadline) IS NOT NULL
            AND COALESCE(s.deadline_at,a.deadline)<=NOW()
          )
        )
      LIMIT 200
    `);

    for (const row of expired) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await finalizeSubmission(conn, row.id, { now: new Date() });
        await conn.commit();

        if (result?.changed) {
          const pref = (await query(
            'SELECT np.submission_received FROM notification_preferences np JOIN assessments a ON a.teacher_id=np.user_id JOIN submissions s ON s.assessment_id=a.id WHERE s.id=?',
            [row.id]
          ))[0];

          if (Number(pref?.submission_received ?? 1) === 1) {
            const sub = (await query(
              'SELECT student_id,title FROM submissions s JOIN assessments a ON a.id=s.assessment_id WHERE s.id=?',
              [row.id]
            ))[0];
            const teacher = (await query(
              'SELECT teacher_id,title FROM assessments WHERE id=(SELECT assessment_id FROM submissions WHERE id=?)',
              [row.id]
            ))[0];

            if (teacher) {
              await query(
                'INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)',
                [
                  teacher.teacher_id,
                  'submission',
                  'Assessment auto-submitted',
                  `${sub?.title || teacher.title} was automatically submitted when its time window ended.`,
                  JSON.stringify({ submissionId: row.id })
                ]
              );
            }
          }
        }
      } catch (error) {
        try {
          await conn.rollback();
        } catch {}
        logOperationalError('auto_submit_failure', error, { submissionId: row.id });
      } finally {
        conn.release();
      }
    }

    const dueSoon = await query(`
      SELECT DISTINCT a.id,a.title,a.deadline,cm.student_id,u.email
      FROM assessments a
      JOIN assessment_classes ac ON ac.assessment_id=a.id
      JOIN class_members cm ON cm.class_id=ac.class_id AND cm.status='active'
      JOIN users u ON u.id=cm.student_id AND u.status='active'
      LEFT JOIN notification_preferences np ON np.user_id=cm.student_id
      WHERE a.status IN ('published','active')
        AND a.deadline IS NOT NULL
        AND a.deadline BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL 24 HOUR)
        AND COALESCE(np.deadline_reminder,1)=1
        AND NOT EXISTS (
          SELECT 1 FROM notifications n
          WHERE n.user_id=cm.student_id
            AND n.type='deadline_reminder'
            AND JSON_UNQUOTE(JSON_EXTRACT(n.data,'$.assessmentId'))=CAST(a.id AS CHAR)
            AND n.created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
        )
    `);

    for (const item of dueSoon) {
      const deadlineText = new Date(item.deadline)
        .toISOString()
        .replace('T', ' ')
        .replace(/\.\d{3}Z$/, ' UTC');

      await query(
        'INSERT INTO notifications(user_id,type,title,message,data) VALUES(?,?,?,?,?)',
        [
          item.student_id,
          'deadline_reminder',
          'Assessment deadline approaching',
          `${item.title} is due by ${deadlineText}.`,
          JSON.stringify({ assessmentId: item.id })
        ]
      );
    }

    const pendingReminderEmails = await query(`
      SELECT
        n.id AS notificationId,
        a.title,
        a.deadline,
        u.email
      FROM notifications n
      JOIN users u ON u.id=n.user_id AND u.status='active'
      LEFT JOIN notification_preferences np ON np.user_id=n.user_id
      JOIN assessments a ON a.id=CAST(JSON_UNQUOTE(JSON_EXTRACT(n.data,'$.assessmentId')) AS UNSIGNED)
      WHERE n.type='deadline_reminder'
        AND n.email_sent_at IS NULL
        AND COALESCE(np.deadline_reminder,1)=1
        AND n.created_at >= DATE_SUB(NOW(), INTERVAL 36 HOUR)
      ORDER BY n.created_at ASC
      LIMIT 20
    `);

    for (let index = 0; index < pendingReminderEmails.length; index += 4) {
      const batch = pendingReminderEmails.slice(index, index + 4).map((item) => {
        const deadlineText = new Date(item.deadline)
          .toISOString()
          .replace('T', ' ')
          .replace(/\.\d{3}Z$/, ' UTC');

        return deliverDeadlineReminderEmail({ ...item, deadlineText });
      });

      await Promise.all(batch);
    }
  } catch (error) {
    logOperationalError('scheduled_job_failure', error);
  } finally {
    if (releaseSchedulerLock) {
      try {
        await releaseSchedulerLock();
      } catch (error) {
        logOperationalError('scheduler_lock_release_failure', error);
      }
    }

    lockConnection?.release();
    scheduledJobsRunning = false;
  }
}
