#!/usr/bin/perl

# State of one Miniserver as JSON for the settings page (ui.js):
# last backup, next backup and the backups found in the storage.
# Call: history.cgi?ms=1

use strict;
use warnings;
use LoxBerry::System;
use CGI;
use Config::Simple '-strict';
use JSON;
use POSIX qw(mktime);

my $ms          = CGI->new->param('ms') // '';
answer( '404 Not Found', { error => 'unknown Miniserver' } ) if ( $ms !~ /^[1-9]\d{0,2}$/ );
my ( $name, $address ) = miniserver();
answer( '404 Not Found', { error => 'unknown Miniserver' } ) if ( !defined $name );

my %config;
Config::Simple->import_from( "$lbpconfigdir/miniserverbackup-ng.cfg", \%config );
# The file is empty for a moment while the settings are saved
answer( '503 Service Unavailable', { error => 'no configuration' } ) if ( !defined $config{'MINISERVERBACKUP.MSBACKUP_USE'} );

my $now      = time;
my $last     = number( setting('LAST_SAVE') );
my $error    = number( setting('LAST_ERROR') );
my $interval = setting('BACKUP_INTERVAL') =~ /^(-?\d+)$/ ? $1 + 0 : 0;

my ( $state, @files ) = backups();
answer( '200 OK', {
    now      => $now,
    last     => $last,
    interval => $interval,
    due      => $interval > 0 ? due() : undef,
    # createmsbackup.php pauses for a day after an error, a success resets the value
    error    => $error,
    retry    => $error && $error + 86400 > $now ? $error + 86400 : undef,
    storage  => $state,
    files    => \@files,
} );

# Read directly: LoxBerry::System::get_miniservers() could ask the Cloud DNS,
# which only allows a limited number of requests
sub miniserver
{
    my $file = "$lbhomedir/config/system/general";
    if ( open( my $json, '<', "$file.json" ) )
    {
        local $/;
        my $found = decode_json(<$json>)->{Miniserver}{$ms} or return;
        my @found = map { $_ // '' } @$found{ 'Name', 'Ipaddress' };
        utf8::encode($_) foreach (@found);
        return @found;
    }
    my $old = Config::Simple->new("$file.cfg") or return;
    return ( scalar $old->param("MINISERVER$ms.NAME"), scalar $old->param("MINISERVER$ms.IPADDRESS") );
}

sub setting
{
    my ($key) = @_;
    return $config{"MINISERVERBACKUP.$key$ms"} // '';
}

sub number
{
    my ($value) = @_;
    return $value =~ /^\d+$/ && $value > 0 ? $value + 0 : undef;
}

# Same rule as in createmsbackup.php: the interval has elapsed and, from one
# day upwards, the selected time of the day has been reached
sub due
{
    my $due = $last ? $last + $interval * 60 : $now;
    if ( $interval >= 1440 && setting('BACKUP_SCHEDULE_TIME') =~ /^(\d\d):(\d\d)$/ )
    {
        my ( $hour, $minute ) = ( $1, $2 );
        my @day = ( localtime $due )[ 3, 4, 5 ];
        my $at  = mktime( 0, $minute, $hour, @day, 0, 0, -1 );
        $due = $at if ( $at > $due );
    }
    return $due;
}

# A network share can be slow or gone, so the listing runs with a time limit
sub backups
{
    my $folder = "$lbphtmldir/backups/" . sprintf( '%03d_', $ms ) . $name;
    return ('empty') if ( !-l $folder && !-d $folder );

    open( STDERR, '>', '/dev/null' );
    open( my $find, '-|', 'timeout', '20', 'find', "$folder/", '-mindepth', '1', '-maxdepth', '1', '-name', 'Backup_*', '-printf', '%y\t%s\t%f\n' ) or return ('unreadable');
    my ( @all, @own );
    while ( my $line = <$find> )
    {
        chomp $line;
        my ( $type, $size, $entry ) = split( /\t/, $line, 3 );
        next if ( $entry !~ /^Backup_(.+)_(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)_([^_]*?)(?:\.7z|\.zip)?$/i );
        my ( $from, $version ) = ( $1, $8 );
        my $time = mktime( $7, $6, $5, $4, $3 - 1, $2 - 1900, 0, 0, -1 );
        next if ( !defined $time );
        $version = join( '.', map { $_ + 0 } $version =~ /\d\d/g ) if ( $version =~ /^\d{8}$/ );
        my %file = ( time => $time, size => $type eq 'd' ? undef : $size + 0, version => $version );
        push( @all, \%file );
        push( @own, \%file ) if ( $from eq ( $address // '' ) );
    }
    close($find) or return ('unreadable');

    # Several Miniservers can share one folder
    @all = @own if (@own);
    return ( @all ? 'ok' : 'empty', sort { $a->{time} <=> $b->{time} } @all );
}

sub answer
{
    my ( $status, $data ) = @_;
    print "Status: $status\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\n\r\n";
    print JSON->new->canonical->encode($data);
    exit;
}
