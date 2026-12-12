import { useArchive } from '../ArchiveContext.js'
import { InboxView } from '../lazyViews.js'

export function InboxRoute() {
  const {
    items,
    localContributor,
    projects,
    activities,
    projectTemplates,
    processingJobs,
    locale,
    openFromView,
    bulkUpdateItems,
    retryProcessingJob,
    createActivity,
  } = useArchive()
  return (
    <InboxView
      actor={localContributor.actorId}
      items={items}
      projects={projects}
      activities={activities}
      templates={projectTemplates}
      jobs={processingJobs}
      locale={locale}
      onOpen={openFromView}
      onBulkUpdate={bulkUpdateItems}
      onRetryJob={retryProcessingJob}
      onCreateActivity={createActivity}
    />
  )
}
