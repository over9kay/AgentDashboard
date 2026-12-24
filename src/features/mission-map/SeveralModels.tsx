// Offers two or three models for one step. Each of them tries it on its own, and the owner picks one of the results.
import {Plus, X} from 'lucide-react'
import {ModelOptions, effortName, modelName, useOrbit} from '../../app/client'
import {Button} from '../../components/ui-kit'
import {fitEffort, suggestRoutes, usageText} from '../../shared/contest.ts'
import type {Route} from '../../shared/effort-route.ts'
import './several-models.css'

type Offered = {name: string; levels: string[]}
/** routes is empty while the step is not tried with several models. own is the model that would work on it then. */
type Props = {own: Route; routes: Route[]; change: (routes: Route[]) => void; error: string}
export function SeveralModels({own, routes, change, error}: Props) {
 const {db} = useOrbit()
 const models: Offered[] = (db.models || []).filter((m: Partial<Offered>) => m.levels?.length)
 const levelsOf = (name: string) => models.find(m => m.name === name)?.levels ?? []
 // Without a second model there is nothing to compare.
 if (!routes.length && suggestRoutes(models, [own]).length < 2) return null
 return (
  <div className="sm-field stack">
   <label className="row">
    <input type="checkbox" checked={!!routes.length} onChange={e => change(e.target.checked ? suggestRoutes(models, [own]) : [])} />
    Try with several models
   </label>
   {!!routes.length && (
    <>
     <small>Each model works in its own copy of the project. A reviewer compares the results and you pick one.</small>
     {routes.map((route, i) => {
      const number = i + 1
      const levels = levelsOf(route.model)
      const set = (next: Route) => change(routes.map((old, at) => (at === i ? next : old)))
      return (
       <div className="sm-model" key={'model-' + number}>
        <label>
         Model {number}
         <select value={route.model} onChange={e => set({model: e.target.value, effort: fitEffort(levelsOf(e.target.value), route.effort)})}>
          {!levels.length && (
           <option value={route.model} disabled>
            {modelName(route.model)} · unavailable
           </option>
          )}
          <ModelOptions models={models} />
         </select>
        </label>
        <label>
         Effort {number}
         <select value={route.effort} disabled={!levels.length} onChange={e => set({...route, effort: e.target.value})}>
          {!levels.includes(route.effort) && (
           <option value={route.effort} disabled>
            {effortName(route.model, route.effort)}
           </option>
          )}
          {levels.map(level => (
           <option key={level} value={level}>
            {effortName(route.model, level)}
           </option>
          ))}
         </select>
        </label>
        {routes.length > 2 && (
         <Button variant="icon" label={'Remove model ' + number} icon={<X />} onClick={() => change(routes.filter((_, at) => at !== i))} />
        )}
       </div>
      )
     })}
     <div className="row spread sm-end">
      <strong>{usageText(routes.length)}</strong>
      {routes.length < 3 && (
       <Button icon={<Plus />} onClick={() => change(suggestRoutes(models, routes))}>
        Add a third model
       </Button>
      )}
     </div>
     {error && (
      <small className="red" role="alert">
       {error}
      </small>
     )}
    </>
   )}
  </div>
 )
}
