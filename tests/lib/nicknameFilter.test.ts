import { test, describe } from 'node:test'
import assert from 'node:assert/strict'

import { validateNickname, NICK_MAX_LEN } from '../../src/lib/nicknameFilter.ts'

describe('validateNickname', () => {
  test('정상 닉네임 통과 + trim 적용', () => {
    assert.equal(validateNickname('건축왕').ok, true)
    assert.equal(validateNickname('건축왕').nick, '건축왕')
    assert.equal(validateNickname('  코딩  ').nick, '코딩') // 앞뒤 공백 제거
    assert.equal(validateNickname('abc12').ok, true)        // 영문+숫자 5자
  })

  test('길이 제한 (2 ~ 15자)', () => {
    assert.equal(validateNickname('가').ok, false)            // 1자 미만
    assert.equal(validateNickname('가나').ok, true)           // 2자
    assert.equal(NICK_MAX_LEN, 15)
  })

  test('한글·영문·숫자·혼합 닉네임은 15자 허용, 16자 거부', () => {
    for (const nick of ['가나다라마바사아자차카타파하가', 'abcdefghijklmno', '123456789012345', '가나다라마abcde12345']) {
      assert.equal(validateNickname(`  ${nick}  `).nick, nick)
      assert.equal(validateNickname(`${nick}1`).ok, false)
    }
  })

  test('허용 문자셋 — 공백/특수문자/색상코드 거부', () => {
    assert.equal(validateNickname('건축 왕').ok, false)  // 내부 공백
    assert.equal(validateNickname('건축!').ok, false)    // 특수문자
    assert.equal(validateNickname('&a건축').ok, false)   // 색상코드(& 기호)
    assert.equal(validateNickname('건축👍').ok, false)   // 이모지
  })

  test('운영 사칭(예약어) 차단 — 대소문자 무시, 숫자 혼합도 차단', () => {
    assert.equal(validateNickname('관리자').ok, false)
    assert.equal(validateNickname('admin').ok, false)
    assert.equal(validateNickname('ADMIN').ok, false)   // 대문자
    assert.equal(validateNickname('운영자1').ok, false) // 숫자 뒤섞임
  })

  test('정치/논란/혐오/비속어 차단', () => {
    assert.equal(validateNickname('윤석열').ok, false)
    assert.equal(validateNickname('김정은').ok, false)
    assert.equal(validateNickname('시발').ok, false)
    assert.equal(validateNickname('병신').ok, false)
    assert.equal(validateNickname('fuck').ok, false)
  })

  test('숫자 끼워넣기 우회(시1발→시발) 차단', () => {
    assert.equal(validateNickname('시1발').ok, false)
    assert.equal(validateNickname('병8신').ok, false)
  })

  test('금지어를 부분으로 포함해도 차단', () => {
    assert.equal(validateNickname('개새끼').ok, false)
    assert.equal(validateNickname('시발럼').ok, false) // 시발 포함(4자)
  })

  test('빈 입력 거부', () => {
    assert.equal(validateNickname('').ok, false)
    assert.equal(validateNickname('   ').ok, false)
  })
})
