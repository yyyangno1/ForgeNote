// Never equate requesting --full with actually completing all samples.
function serviceSamplesComplete(report) {
  if (report.completed !== true || report.quick !== false || !report.cases?.length) return false
  const required = { homeServiceBatch: 20, diaryListService: 100, diaryCalendarService: 100, learningStateService: 10, diarySaveDurableService: 100, consistentBackupService: 1 }
  return report.cases.every(row => row.correct === true && Object.entries(required).every(([name, count]) => {
    const operation = row.operations?.[name]
    return operation?.count === count && Array.isArray(operation.samplesMs) && operation.samplesMs.length === count && operation.samplesMs.every(value => Number.isFinite(value) && value >= 0)
  }))
}
module.exports = { serviceSamplesComplete }
