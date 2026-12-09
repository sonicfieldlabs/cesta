import { useArchive } from '../ArchiveContext.js'
import { InboxView } from '../lazyViews.js'

export function InboxRoute() {
  const {
    items,
    projects,
    activities,
    projectTemplates,
    processingJobs,
    locale,
    setOpenItemId,
    bulkUpdateItems,
    retryProcessingJob,
    createActivity,
  } = useArchive()
  return (
    <InboxView
      items={items}
      projects={projects}
      activities={activities}
      templates={projectTemplates}
      jobs={processingJobs}
      locale={locale}
      onOpen={setOpenItemId}
      onBulkUpdate={bulkUpdateItems}
      onRetryJob={retryProcessingJob}
      onCreateActivity={createActivity}
    />
  )
}
