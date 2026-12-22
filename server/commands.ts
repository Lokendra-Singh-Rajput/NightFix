import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'

const localTirion=join(homedir(),'.local/bin/tirion')
export const tirion=[localTirion,'/opt/homebrew/bin/tirion','/usr/local/bin/tirion'].find(path=>existsSync(path))??localTirion
export const github=['/opt/homebrew/bin/gh','/usr/local/bin/gh','/usr/bin/gh'].find(path=>existsSync(path))??'/usr/bin/gh'
