import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { authorization, basicAuthorization, digestResponse, formatDigest, parseChallenges, pickChallenge } from './digest.js'

const hash = (text: string): string => createHash('md5').update(text).digest('hex')

// The example of RFC 2617, section 3.5.
const RFC = { username: 'Mufasa', password: 'Circle Of Life', realm: 'testrealm@host.com', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093', opaque: '5ccc069c403ebaf9f0171e9517f40e41' }

describe('challenges', () => {
  it('reads Digest and Basic, quoted and bare, from one value or several', () => {
    const challenges = parseChallenges([
      'Digest realm="IP Camera(C1234)", nonce="a1b2", qop="auth,auth-int", opaque="xyz", stale=FALSE',
      'Basic realm="IP Camera(C1234)"',
    ])
    expect(challenges).toEqual([
      { scheme: 'digest', params: { realm: 'IP Camera(C1234)', nonce: 'a1b2', qop: 'auth,auth-int', opaque: 'xyz', stale: 'FALSE' } },
      { scheme: 'basic', params: { realm: 'IP Camera(C1234)' } },
    ])
    expect(parseChallenges(['Basic realm="cam", Digest realm="cam", nonce="n"']).map(challenge => challenge.scheme)).toEqual(['basic', 'digest'])
    expect(parseChallenges(['Digest realm="a \\"quoted\\" realm", nonce=n1'])[0]!.params).toEqual({ realm: 'a "quoted" realm', nonce: 'n1' })
  })

  it('prefers Digest with MD5, and passes over algorithms it cannot do', () => {
    const sha = parseChallenges(['Digest realm="r", nonce="1", algorithm=SHA-256'])
    const md5 = parseChallenges(['Digest realm="r", nonce="2", algorithm=MD5'])
    const basic = parseChallenges(['Basic realm="r"'])
    expect(pickChallenge([...basic, ...sha, ...md5])?.params.nonce).toBe('2')
    expect(pickChallenge([...sha, ...basic])?.scheme).toBe('basic')
    expect(pickChallenge(sha)).toBeUndefined()
    expect(pickChallenge([])).toBeUndefined()
  })
})

describe('answers', () => {
  it('computes the RFC 2617 example', () => {
    expect(digestResponse({ ...RFC, method: 'GET', uri: '/dir/index.html', qop: { nc: '00000001', cnonce: '0a4f113b' } })).toBe('6629fae49393a05397450978507c4ef1')
  })

  it('computes the form without qop', () => {
    const expected = hash(`${hash('admin:cam:hunter2')}:n0nce:${hash('DESCRIBE:rtsp://192.0.2.9/stream')}`)
    expect(digestResponse({ username: 'admin', password: 'hunter2', realm: 'cam', nonce: 'n0nce', method: 'DESCRIBE', uri: 'rtsp://192.0.2.9/stream' })).toBe(expected)
  })

  it('writes the header with qop=auth when offered, and gives back opaque and algorithm', () => {
    const [challenge] = parseChallenges([`Digest realm="${RFC.realm}", qop="auth,auth-int", nonce="${RFC.nonce}", opaque="${RFC.opaque}", algorithm=MD5`])
    expect(authorization(challenge!, RFC, 'GET', '/dir/index.html', 1, '0a4f113b')).toBe(
      `Digest username="Mufasa", realm="testrealm@host.com", nonce="${RFC.nonce}", uri="/dir/index.html", qop=auth, nc=00000001, cnonce="0a4f113b", `
      + `response="6629fae49393a05397450978507c4ef1", opaque="${RFC.opaque}", algorithm=MD5`,
    )
  })

  it('counts nc in hex', () => {
    const [challenge] = parseChallenges(['Digest realm="r", nonce="n", qop="auth"'])
    expect(authorization(challenge!, { username: 'u', password: 'p' }, 'PLAY', '/', 26, 'c')).toContain('nc=0000001a')
  })

  it('writes the header without qop when the camera offers none', () => {
    const [challenge] = parseChallenges(['Digest realm="cam", nonce="n0nce"'])
    const expected = hash(`${hash('admin:cam:hunter2')}:n0nce:${hash('SETUP:rtsp://192.0.2.9/back')}`)
    expect(authorization(challenge!, { username: 'admin', password: 'hunter2' }, 'SETUP', 'rtsp://192.0.2.9/back')).toBe(
      `Digest username="admin", realm="cam", nonce="n0nce", uri="rtsp://192.0.2.9/back", response="${expected}"`,
    )
  })

  it('escapes quotes in a user name', () => {
    expect(formatDigest([['username', 'a"b\\c'], ['qop', 'auth', 'bare']])).toBe('Digest username="a\\"b\\\\c", qop=auth')
  })

  it('writes Basic', () => {
    expect(basicAuthorization('admin', 'p@ss:word')).toBe(`Basic ${Buffer.from('admin:p@ss:word').toString('base64')}`)
    const [challenge] = parseChallenges(['Basic realm="x"'])
    expect(authorization(challenge!, { username: 'admin', password: 'pw' }, 'DESCRIBE', 'rtsp://h/')).toBe(basicAuthorization('admin', 'pw'))
  })
})
