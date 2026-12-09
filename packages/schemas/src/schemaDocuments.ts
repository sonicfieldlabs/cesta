// The published JSON Schema documents, keyed by the names the generated validators use.
import activitySchema from '../../../schemas/json-schema/activity.schema.json'
import agentIdentitySchema from '../../../schemas/json-schema/agent-identity.schema.json'
import annotationSchema from '../../../schemas/json-schema/annotation.schema.json'
import audioEditRecipeSchema from '../../../schemas/json-schema/audio-edit-recipe.schema.json'
import audioAssetSchema from '../../../schemas/json-schema/audio-asset.schema.json'
import bundleSchema from '../../../schemas/json-schema/cesta-project-bundle.schema.json'
import captureEventSchema from '../../../schemas/json-schema/capture-event.schema.json'
import commonSchema from '../../../schemas/json-schema/common.schema.json'
import itemSchema from '../../../schemas/json-schema/item.schema.json'
import listeningRecordSchema from '../../../schemas/json-schema/listening-record.schema.json'
import locationSchema from '../../../schemas/json-schema/location.schema.json'
import metadataTemplateSchema from '../../../schemas/json-schema/metadata-template.schema.json'
import projectSchema from '../../../schemas/json-schema/project.schema.json'
import researchIntegrationPolicySchema from '../../../schemas/json-schema/research-integration-policy.schema.json'

export const schemas = {
  common: commonSchema,
  project: projectSchema,
  activity: activitySchema,
  researchIntegrationPolicy: researchIntegrationPolicySchema,
  agentIdentity: agentIdentitySchema,
  location: locationSchema,
  metadataTemplate: metadataTemplateSchema,
  annotation: annotationSchema,
  audioAsset: audioAssetSchema,
  audioEditRecipe: audioEditRecipeSchema,
  captureEvent: captureEventSchema,
  listeningRecord: listeningRecordSchema,
  item: itemSchema,
  bundle: bundleSchema,
} as const
