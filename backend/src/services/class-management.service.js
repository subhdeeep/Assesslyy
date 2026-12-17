export async function inspectClassDeletionImpact(queryFn, classId) {
  // Keep the class row as the aggregate root so its roster is counted even
  // when it has no assessments. Academic records are only inspected here.
  const result = await queryFn(`
    SELECT COUNT(DISTINCT linked.assessment_id) assessment_count,COUNT(DISTINCT cm.id) member_count,
      COUNT(DISTINCT s.id) submission_count,COUNT(DISTINCT r.id) result_count
    FROM classes c
    LEFT JOIN (
      SELECT assessment_id FROM assessment_classes WHERE class_id=?
      UNION
      SELECT id AS assessment_id FROM assessments WHERE class_id=?
    ) linked ON 1=1
    LEFT JOIN submissions s ON s.assessment_id=linked.assessment_id
    LEFT JOIN results r ON r.submission_id=s.id
    LEFT JOIN class_members cm ON cm.class_id=c.id
    WHERE c.id=?`, [classId, classId, classId]);
  const rows = Array.isArray(result?.[0]) && result.length === 2 ? result[0] : result;
  const impact = rows[0] || {};
  return {
    assessmentCount: Number(impact.assessment_count || 0),
    memberCount: Number(impact.member_count || 0),
    submissionCount: Number(impact.submission_count || 0),
    resultCount: Number(impact.result_count || 0)
  };
}

/** Class access is based on an active membership, independent of class lifecycle labels. */
export async function studentHasAssessmentClass(queryFn, assessmentId, studentId) {
  const rows = await queryFn(
    `SELECT c.id FROM assessment_classes ac
     JOIN classes c ON c.id=ac.class_id
     JOIN class_members cm ON cm.class_id=c.id AND cm.student_id=? AND cm.status='active'
     WHERE ac.assessment_id=? LIMIT 1`,
    [studentId, assessmentId]
  );
  return rows.length > 0;
}

/** Existing attempts remain resumable if class membership later changes. */
export async function studentHasInProgressAssessment(queryFn, assessmentId, studentId) {
  const rows = await queryFn(
    `SELECT id FROM submissions
     WHERE assessment_id=? AND student_id=? AND status='in_progress'
     LIMIT 1`,
    [assessmentId, studentId]
  );
  return rows.length > 0;
}
