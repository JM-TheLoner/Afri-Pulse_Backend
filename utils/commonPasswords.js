// Passwords that are far too easy to guess. Compared in lowercase. Only entries of 10 or more
// characters matter, because shorter passwords are already refused. Add more whenever you like.
module.exports = new Set([
    '1234567890', '0123456789', '0987654321', '9876543210', '1234567891', '1234512345',
    '1111111111', '0000000000', '1212121212', '1231231231', '1q2w3e4r5t', '1qaz2wsx3e',
    'qwertyuiop', 'asdfghjkl1', 'asdfghjkl;', 'zxcvbnm123', 'qazwsxedcr', 'qwerty1234',
    'qwerty12345', 'qwerty123456', 'qwertyuiop1', 'abcdefghij', 'abcd123456', 'abc1234567',
    'abcdefg123', 'password12', 'password123', 'password1234', 'password12345',
    'password123456', 'passw0rd123', 'p@ssw0rd12', 'p@ssw0rd123', 'p@ssword12',
    'p@ssword123', 'password!!', 'password01', 'password11', 'password22', 'passwordpassword',
    'iloveyou12', 'iloveyou123', 'iloveyou1234', 'welcome123', 'welcome1234', 'welcome@123',
    'letmein123', 'letmein1234', 'changeme12', 'changeme123', 'admin12345', 'admin123456',
    'administrator', 'adminadmin', 'adminadmin1', 'superman123', 'trustno1234', 'monkey1234',
    'dragon1234', 'football123', 'football1234', 'baseball123', 'princess123', 'sunshine123',
    'master1234', 'shadow1234', 'michael123', 'jennifer123', 'whatever123', 'freedom123',
    'blessing123', 'blessing1234', 'godisgood123', 'godisgood12', 'jesus12345', 'jesuslove12',
    'nigeria123', 'nigeria1234', 'lagos12345', 'naija12345', 'ibadan1234', 'abuja12345',
    'afripulse', 'afripulse1', 'afripulse12', 'afripulse123', 'afripulsehub', 'bloodbank123',
    'blooddonor1', 'blooddonor12', 'blooddonor123', 'donateblood', 'donateblood1',
])
