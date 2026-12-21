export type Usage = Record<string, number>
export type Balance = {blocked:string[], spent:number, limit:number, deadline:number}
export async function guard(state:Balance, usage:()=>Promise<Usage>, save:()=>void,
  reset?: (provider:string)=>Promise<void>, notify:(message:string)=>void=console.warn) {
  const pending = new Set(state.blocked)
  const sample = async ()=>{
    const values = await usage()
    for(const [key,n] of Object.entries(values)){
      if(!/^[a-z0-9_-]{1,32}$/i.test(key) || !Number.isFinite(n) || n<0 || n>100) throw Error('Invalid usage')
      if(n<10) pending.add(key)
      else pending.delete(key)
    }
    state.blocked = [...pending]
    save()
    return values
  }
  const values=await sample()
  if(pending.size){
    for(const key of pending) notify('Paused · '+key+' · '+(values[key]===undefined?'unknown':values[key]+'% remaining'))
    if(reset){
      for(const key of pending) await reset(key)
      await sample()
    }
    if(pending.size) throw Error('Quota paused')
  }
  if(Date.now()>=state.deadline) throw Error('Deadline reached')
}
